//! Local demonstration with synthetic identities. No network or v4 data.
use serotine_v5::{Device, Issuer, MAX_EXTENSION, PairDirectory, Result, Trust};

fn main() -> Result<()> {
    let now = 1_800_000_000;
    let (a, b) = ([1; 16], [2; 16]);
    let mut bowen = Device::new(a);
    let mut louis = Device::new(b);
    let directory = PairDirectory::new()?;
    let trust = Trust {
        directory: directory.public_key()?,
        earliest: now,
    };
    println!("Generating five issuer keys. RSA-15360 can take several minutes.");
    let issuer = Issuer::generate()?;
    println!("Issuing a one-use prekey with all five signatures.");
    let offer = louis.issue(&issuer, now + 600)?;
    let (recipient, sender) = directory.snapshot(&b, offer, &a, &bowen.identity_point(), now)?;
    let first = bowen.start(b, &recipient, &trust, None, now, b"196")?;
    let (from, received) = louis.accept(&first, &trust, now, |id| {
        assert_eq!(id, a);
        Ok(sender.clone())
    })?;
    assert_eq!(from, a);
    assert_eq!(received, b"196");
    let ledger = [b.len(), recipient.len(), first.len(), a.len(), sender.len()];
    println!(
        "Received 196. Five records in bytes {ledger:?}, total {}",
        ledger.iter().sum::<usize>()
    );
    assert_eq!(ledger, [16, 62373, 17164, 16, 823]);
    let reply = louis.session(&a)?.send(b"ok", &[])?;
    assert_eq!(bowen.session(&b)?.receive(&reply)?.text, b"ok");
    for size in [0, MAX_EXTENSION] {
        let frame = bowen.session(&b)?.send(b"196", &vec![1; size])?;
        let decoded = louis.session(&a)?.receive(&frame)?;
        assert_eq!(decoded.text, b"196");
        assert_eq!(decoded.extension.len(), size);
        println!(
            "Later text, {} bytes total, {} extra",
            frame.len(),
            frame.len() - 3
        );
    }
    Ok(())
}
