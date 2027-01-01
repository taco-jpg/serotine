use super::*;
use crate::{
    auth::{KEY_BYTES, SIG_BYTES},
    exchange::OFFER,
};
const A: Address = [1; 16];
const B: Address = [2; 16];
const NOW: u64 = 1_800_000_000;

#[test]
fn wire_accounting() {
    assert_eq!(KEY_BYTES, 7811);
    assert_eq!(SIG_BYTES, 43886);
    assert_eq!(contact::RECORD, 61617);
    assert_eq!(directory::PROOF, 756);
    assert_eq!(FIRST_EXTRA, 17161);
    assert_eq!(LOOKUP_EXTRA + FIRST_EXTRA + 3, 80392);
    assert_eq!(MAX_EXTRA, 800);
}

#[test]
fn malformed_directory_replies() {
    let directory = PairDirectory::new().unwrap();
    let trust = Trust {
        directory: directory.public_key().unwrap(),
        earliest: NOW,
    };
    let (good, other) = directory
        .snapshot(&B, &vec![0; contact::RECORD], &A, &[1; 67], NOW)
        .unwrap();
    let verify = |record: &[u8]| trust.verify(0, &B, record, contact::RECORD, NOW).is_ok();
    assert!(verify(&good));
    for i in [
        0,
        contact::RECORD,
        contact::RECORD + 5,
        good.len() - 88,
        good.len() - 1,
    ] {
        let mut changed = good.clone();
        changed[i] ^= 1;
        assert!(!verify(&changed));
    }
    assert!(!verify(&good[1..]));
    assert!(!verify(&other));
    assert!(trust.verify(1, &A, &other, 67, NOW).is_ok());
    assert!(trust.verify(1, &B, &other, 67, NOW).is_err());
    assert!(trust.verify(1, &A, &other, 67, NOW + 301).is_err());
    let untrusted = Trust {
        directory: PairDirectory::new().unwrap().public_key().unwrap(),
        earliest: NOW,
    };
    assert!(untrusted.verify(1, &A, &other, 67, NOW).is_err());
}

#[test]
#[ignore = "generates a full RSA-15360 key and all four other signing keys, run with --release --ignored"]
fn real_nine_family_contact() -> Result<()> {
    let issuer = Issuer::generate()?;
    persistent_contact(&issuer)?;
    let mut sender = Device::new(A);
    let mut recipient = Device::new(B);
    let directory = PairDirectory::new()?;
    let trust = Trust {
        directory: directory.public_key()?,
        earliest: NOW,
    };
    let record = recipient.issue(&issuer, NOW + 60)?.to_vec();
    let (reply, reverse) = directory.snapshot(&B, &record, &A, &sender.identity_point(), NOW)?;
    let pin = issuer.fingerprint();

    // Re-sign the directory snapshot after changing each signature in turn.
    // This reaches the actual mandatory algorithm check, not just inclusion.
    for offset in [0, 1920, 1920 + 29792, 1920 + 29792 + 406, SIG_BYTES - 10804] {
        let mut changed = record.clone();
        changed[24 + OFFER + KEY_BYTES + offset] ^= 1;
        let (bad, _) = directory.snapshot(&B, &changed, &A, &sender.identity_point(), NOW)?;
        assert!(
            sender
                .start(B, &bad, &trust, Some(&pin), NOW, b"196")
                .is_err()
        );
        assert!(sender.session(&B).is_err());
    }
    assert!(
        sender
            .start(B, &reply, &trust, Some(&[0; 64]), NOW, b"196")
            .is_err()
    );
    assert_eq!(
        sender.start(B, &reply, &trust, None, NOW + 60, b"196"),
        Err(Error::Expired)
    );
    let frame = sender.start(B, &reply, &trust, Some(&pin), NOW, b"196")?;
    assert_eq!(sender.fingerprint(&B), Some(&pin));
    assert_eq!(sender.retry_first(&B), Some(frame.as_slice()));
    assert_eq!(
        sender.start(B, &reply, &trust, None, NOW, b"different"),
        Err(Error::Spent)
    );
    assert_eq!(16 + reply.len() + frame.len() + 16 + reverse.len(), 80392);
    for i in [
        0,
        1,
        17,
        33,
        33 + 1024,
        33 + 1091,
        33 + 1091 + 1568,
        frame.len() - 1,
    ] {
        let mut wrong = frame.clone();
        wrong[i] ^= 1;
        assert!(
            recipient
                .accept(&wrong, &trust, NOW, |_| panic!(
                    "lookup before authentication"
                ))
                .is_err()
        );
        assert!(recipient.session(&A).is_err());
    }
    let (_, wrong_sender) =
        directory.snapshot(&B, &record, &A, &Device::new(A).identity_point(), NOW)?;
    assert!(
        recipient
            .accept(&frame, &trust, NOW, |_| Ok(wrong_sender))
            .is_err()
    );
    let (who, plain) = recipient.accept(&frame, &trust, NOW, |peer| {
        assert_eq!(peer, A);
        Ok(reverse)
    })?;
    assert_eq!((who, plain), (A, b"196".to_vec()));
    assert!(matches!(
        recipient.accept(&frame, &trust, NOW, |_| unreachable!()),
        Err(Error::Spent)
    ));
    let normal = recipient.session(&A)?.send(b"reply", &[])?;
    assert_eq!(sender.session(&B)?.receive(&normal)?.text, b"reply");
    let max = sender.session(&B)?.send(b"196", &[1; 724])?;
    assert_eq!(max.len(), 803);
    assert_eq!(recipient.session(&A)?.receive(&max)?.text, b"196");
    Ok(())
}

fn persistent_contact(issuer: &Issuer) -> Result<()> {
    use std::{env, fs};
    let temp = env::temp_dir().join(format!(
        "serotine-v5-{:032x}",
        u128::from_be_bytes(random()?)
    ));
    provider(fs::create_dir(&temp))?;
    let a = temp.join("sender.db");
    let b = temp.join("receiver.db");
    let key_a = Zeroizing::new(random()?);
    let key_b = Zeroizing::new(random()?);
    let dir = PairDirectory::new()?;
    let trust = Trust {
        directory: dir.public_key()?,
        earliest: NOW,
    };
    let mut alice = Mailbox::create(&a, A, key_a.clone())?;
    let mut bob = Mailbox::create(&b, B, key_b.clone())?;
    let record = bob.issue(issuer, NOW + 300)?;
    let (lookup, reverse) = dir.snapshot(&B, &record, &A, &alice.identity_point()?, NOW)?;
    let first = || FirstSend {
        peer: B,
        id: [3; 16],
        reply: &lookup,
        trust: &trust,
        pin: None,
        now: NOW,
        text: b"196",
    };
    let msg = alice.start(first())?;
    drop((alice, bob));
    assert!(Mailbox::open(&a, A, key_b.clone()).is_err());
    let mut alice = Mailbox::open(&a, A, key_a.clone())?;
    let mut bob = Mailbox::open(&b, B, key_b.clone())?;
    assert_eq!(alice.retry([3; 16])?, msg);
    assert_eq!(alice.start(first()), Err(Error::Spent));
    assert!(
        bob.accept(&msg, &trust, NOW, |_| Err(Error::Rejected))
            .is_err()
    );
    let (peer, id) = bob.accept(&msg, &trust, NOW, |_| Ok(reverse))?;
    assert_eq!(peer, A);
    drop(bob);
    let mut bob = Mailbox::open(&b, B, key_b.clone())?;
    assert_eq!(bob.inbox(id)?.1.text, b"196");
    assert_eq!(
        bob.accept(&msg, &trust, NOW, |_| unreachable!()),
        Err(Error::Spent)
    );
    // A duplicate local ID fails after staging a state update. The SQLite
    // rollback must preserve both the outbox bytes and the unused chain key.
    assert_eq!(
        alice.send(B, [3; 16], b"not committed", &[]),
        Err(Error::Storage)
    );
    assert_eq!(alice.retry([3; 16])?, msg);
    let one = alice.send(B, [4; 16], b"first", &[])?;
    let two = alice.send(B, [5; 16], b"second", &[])?;
    bob.receive(A, &two)?;
    drop(bob);
    let mut bob = Mailbox::open(&b, B, key_b.clone())?;
    let delivered = bob.receive(A, &one)?;
    assert_eq!(bob.inbox(delivered)?.1.text, b"first");
    assert_eq!(bob.receive(A, &one), Err(Error::Replay));
    alice.begin_refresh(B)?;
    for n in 6..9 {
        let frame = alice.send(B, [n; 16], b"data", &[])?;
        bob.receive(A, &frame)?;
        drop((alice, bob));
        alice = Mailbox::open(&a, A, key_a.clone())?;
        bob = Mailbox::open(&b, B, key_b.clone())?;
    }
    for n in 9..12 {
        let reply = bob.send(A, [n; 16], b"response", &[])?;
        alice.receive(B, &reply)?;
        drop((alice, bob));
        alice = Mailbox::open(&a, A, key_a.clone())?;
        bob = Mailbox::open(&b, B, key_b.clone())?;
    }
    let frame = alice.send(B, [12; 16], b"after refresh", &[])?;
    assert_eq!(frame.len(), OVERHEAD + b"after refresh".len());
    let id = bob.receive(A, &frame)?;
    assert_eq!(bob.inbox(id)?.1.text, b"after refresh");
    drop((alice, bob));
    provider(fs::remove_dir_all(temp))?;
    Ok(())
}
