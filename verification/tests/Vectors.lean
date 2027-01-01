import Serotine

/- Local, disposable differential vectors. Expected results always come
from the same executable definitions as the proofs. -/
open Serotine

namespace Browser
open V4

def services (rust : Bool) (fault : String) : Providers where
  inspectRust := if rust then some (fun _ => fault != "inspector") else none
  inspectLegacy := fun _ => true
  ec := fun _ _ _ => fault != "signature" && fault != "ciphertext"
  pq := fun _ _ _ => fault != "pqSignature" && fault != "ciphertext"
  unwrap := fun _ _ _ => some "key"
  decrypt := fun _ _ _ _ => some "message"
  store := fun _ _ _ => fault != "storage"
  utf8 := some

def run : IO Unit := do
  let slot : Slot := ⟨"encapsulation", "wrap"⟩
  for rust in [true, false] do
    for dest in ["a", "b"] do
      for owner in ["a", "b", "c"] do
        for peer in ["a", "b", "c"] do
          for (label, dir) in [("auto", Direction.either), ("incoming", .incoming),
              ("outgoing", .outgoing)] do
            for fault in ["ok", "signature", "pqSignature", "ciphertext", "version",
                "suite", "pin", "storage", "inspector"] do
              let d : Device := ⟨owner, owner, peer, dir, if fault == "pin" then some "x" else none⟩
              let h : Header := ⟨if fault == "suite" then "other" else suite,
                if fault == "version" then 3 else 4, "a", dest, "a", dest, "iv",
                "binding", slot, slot⟩
              let p : Packet := ⟨⟨h, "body"⟩, "vk", "kem", "ec", "pq"⟩
              let ok := (openPacket (services rust fault) d p).isSome
              IO.println s!"v4 {rust} {dest} {owner} {peer} {label} {fault} {ok}"
end Browser

namespace Requests
open Relay

def run : IO Unit := do
  let mut s : State := ⟨0, fun _ => none, []⟩
  -- Time offsets, signed offsets, signer, nonce, action and signature status.
  for (now, stamp, who, nonce, action, valid) in
      ([(0, 60001, 1, 1, "event:sync", true), (0, 60000, 1, 1, "event:sync", true),
        (0, 60000, 1, 1, "event:sync", true), (1, 1, 1, 1, "keys:read", true),
        (1, 1, 2, 1, "keys:read", true), (2, 2, 1, 2, "keys:read", false),
        (2, 2, 1, 2, "keys:read", true), (60000, 0, 1, 3, "event:sync", true),
        (60001, 0, 1, 4, "event:sync", true), (60001, 1, 2, 1, "keys:read", true),
        (60002, 60002, 2, 1, "keys:read", true), (120000, 60000, 1, 1, "event:sync", true),
        (120001, 60000, 1, 1, "event:sync", true), (120001, 120001, 1, 1, "event:sync", true),
        (120002, 60000, 1, 1, "event:sync", true)] :
        List (Int × Int × Nat × Nat × String × Bool)) do
    let key := (toString who, toString nonce)
    let a : Attempt := ⟨now, ⟨key, stamp⟩, action, true, valid, false, fun _ => true⟩
    let next := step s {a with selected := fun _ => decide (Valid a)}
    let ok := next.accepted.length > s.accepted.length
    let row := (next.rows key).getD (-1)
    IO.println s!"relay {now} {stamp} {who} {nonce} {action} {valid} {decide ok} {row}"
    s := next
end Requests

namespace Receiver
open V5

def output (label : String) (w : Window) (f : Frame) : IO Window := do
  let result := receive w f
  let v := result.getD w
  let keys := String.intercalate "," (v.skipped.map toString)
  IO.println s!"{label} {f.index} {f.bodyOK} {result.isSome} {v.epoch} {v.previous} {v.next} [{keys}]"
  return v

def run : IO Unit := do
  let mut w := initial
  let first := [(129, true), (128, false), (128, true), (128, true), (0, false),
    (130, true), (0, true), (0, true), (130, true)]
  for (i, ok) in first ++ ((List.range 131).reverse.map fun i => (i, true)) do
    w ← output "v5" w {epoch := 0, previous := 0, index := i, bodyOK := ok}
  let mut a := initial
  for i in [0, 1, 2] do
    a ← output "reply" a {
      epoch := 0, previous := 0, index := i, kind := 3,
      extensionLen := partCost, recordLen := overhead + partCost, finalReply := i == 2}
  a ← output "old" a {
    epoch := 0, previous := 0, index := 0, kind := 3,
    extensionLen := partCost, recordLen := overhead + partCost}
  let _ ← output "new" a {epoch := 1, previous := 3, index := 0}
end Receiver

namespace Witnesses
open Preview

def run : IO Unit := do
  let claim : Claim := ⟨"owner", 1, "head", "binding"⟩
  for n in List.range 10 do
    let trusted := (List.range n).map toString
    for votes in List.range 10 do
      let keys := (List.range votes).map toString
      let signed := keys.map fun k => Receipt.mk k "valid"
      for extra in ["none", "duplicate", "stale", "anotherHead"] do
        let rs := match extra with
          | "none" => signed
          | "duplicate" => signed ++ signed.take 1
          | _ => signed ++ [⟨toString votes, extra⟩]
        let ok := decide (Quorum trusted (fun _ r => r.raw == "valid") claim rs)
        IO.println s!"witness {n} {votes} {extra} {ok}"
end Witnesses

def main : IO Unit := do
  Browser.run
  Requests.run
  Receiver.run
  Witnesses.run
