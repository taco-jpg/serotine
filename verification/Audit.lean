import Lean.Util.CollectAxioms
import Lean.Elab.Command
import Serotine

open Lean

-- Audit dependencies transitively, including those of helper theorems.
run_cmd do
  let allowed := [``propext, ``Classical.choice, ``Quot.sound]
  let mut checked := 0
  let mut used : List Name := []
  for (name, info) in (← getEnv).constants.toList do
    if `Serotine |>.isPrefixOf name then
      if info.isTheorem then
        let axioms ← collectAxioms name
        for dep in axioms do
          unless allowed.contains dep do throwError "{name} depends on {dep}"
          unless used.contains dep do used := dep :: used
        checked := checked + 1
  if checked == 0 then throwError "No Serotine theorems loaded"
  logInfo m!"Checked {checked} Serotine theorem declarations. Axioms used: {used}"

#check Serotine.V4.delivery
#check Serotine.V4.release_iff
#check Serotine.V4.authentic_envelope
#check Serotine.V4.pinned_peer
#check Serotine.V4.rust_rejection_terminal
#check Serotine.V4.Symbolic.payload_iff
#check Serotine.V4.Symbolic.confidentiality
#check Serotine.Relay.no_replay
#check Serotine.Relay.live_nonce_blocks
#check Serotine.Preview.directory_agreement
#check Serotine.Preview.at_most_once
#check Serotine.Preview.witnessed_origin
#check Serotine.Preview.anchor_failure
#check Serotine.V5.advance_exact
#check Serotine.V5.trace_safety
#check Serotine.V5.replay_rejected

#check Serotine.V4.Routing.specification

-- Fail on drift in the Rust guard or the mapping from the guard to a role.
run_cmd do
  let rust ← IO.FS.readFile "../client-core/src/packet.rs"
  let gate := Serotine.V4.Routing.guardText
  let role := "\"role\": if incoming { \"to\" } else { \"sent\" }"
  let peer := "\"peerId\": if incoming { sender_id.as_str() } else { recipient_id }"
  for text in [gate, role, peer] do
    unless (rust.splitOn text).length == 2 do
      throwError "Review the Rust routing guard against Serotine.Routing before updating the proof"
  logInfo "Rust v4 routing guard and role fields matched."
