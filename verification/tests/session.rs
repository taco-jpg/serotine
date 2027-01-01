// Compiled as a test-only child of session in a disposable copy.
use super::*;

fn pair() -> (Session, Session) {
    let root = Zeroizing::new([9; 32]);
    (
        Session::new(&root, [5; 64], [1; 16], [2; 16], true).unwrap(),
        Session::new(&root, [5; 64], [2; 16], [1; 16], false).unwrap(),
    )
}

#[test]
fn lean_session_trace() {
    let (mut sender, mut receiver) = pair();
    let frames: Vec<_> = (0..=130).map(|_| sender.send(b"", &[]).unwrap()).collect();
    let (mut a, mut b) = pair();
    a.begin_refresh().unwrap();
    for _ in 0..3 {
        b.receive(&a.send(b"", &[]).unwrap()).unwrap();
    }
    let replies: Vec<_> = (0..3).map(|_| b.send(b"", &[]).unwrap()).collect();
    let fresh = b.send(b"", &[]).unwrap();
    let vectors = std::fs::read_to_string(std::env::var("LEAN_VECTORS").unwrap()).unwrap();
    let mut count = 0;
    for row in vectors.lines() {
        if row.starts_with("relay ") || row.starts_with("v4 ") || row.starts_with("witness ") {
            continue;
        }
        let fields: Vec<_> = row.split_whitespace().collect();
        let [label, index, valid, ok, epoch, previous, next, skipped] = fields.as_slice() else {
            panic!("bad vector {row}")
        };
        let (rx, source) = match *label {
            "v5" => (&mut receiver, &frames[index.parse::<usize>().unwrap()]),
            "reply" | "old" => (&mut a, &replies[index.parse::<usize>().unwrap()]),
            "new" => (&mut a, &fresh),
            _ => panic!("unknown case {row}"),
        };
        let mut record = source.clone();
        if *valid == "false" {
            *record.last_mut().unwrap() ^= 1;
        }
        let mut before = Zeroizing::new(Vec::new());
        rx.save(&mut before).unwrap();
        let result = rx.receive(&record);
        assert_eq!(result.is_ok(), *ok == "true", "{row}");
        if result.is_err() {
            let mut after = Zeroizing::new(Vec::new());
            rx.save(&mut after).unwrap();
            assert!(before == after, "state changed on rejection: {row}");
        }
        let dir = &rx.inbound;
        assert_eq!(dir.epoch, epoch.parse::<u32>().unwrap(), "{row}");
        assert_eq!(dir.previous, previous.parse::<u32>().unwrap(), "{row}");
        assert_eq!(dir.index, next.parse::<u32>().unwrap(), "{row}");
        let indices: Vec<_> = rx.skipped.keys().map(u32::to_string).collect();
        assert_eq!(format!("[{}]", indices.join(",")), *skipped, "{row}");
        count += 1;
    }
    assert!(count > 0);
    println!("v5: {count} decisions and receive windows matched");
}
