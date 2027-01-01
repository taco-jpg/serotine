import Serotine.Secrecy

/-!
Relate an actual return value of the executable v4 model to a send event.
The three provider equations below are explicit correctness assumptions
for honest encryptions. They say nothing about arbitrary incoming packets.
-/
namespace Serotine.V4
open Symbolic

structure Emission where
  envelope : Envelope
  contentKey : String
  encoded : String
  text : String

def RoundTrip (v : Providers) (d : Device) (e : Emission) : Prop :=
  let h := e.envelope.header
  (∀ r, Matches d h r →
    v.unwrap d.localId (wrapInput h r) (slot h r).wrapped = some e.contentKey) ∧
  v.decrypt e.contentKey h.iv (aad h) e.envelope.ciphertext = some e.encoded ∧
  v.utf8 e.encoded = some e.text

def traffic (sent : Nat → Emission) (exposed : Endpoint → Prop) : World :=
  ⟨fun i => (sent i).envelope.header, exposed⟩

/-- An accepted text has a corresponding send event. The symbolic observer
cannot derive that event's private atom if both endpoint keys remain private.
Origin needs one sound verifier. Plaintext equality also needs correctness
of unwrap, authenticated decryption and decoding on honest packets. -/
theorem delivery {v : Providers} {d : Device} {p : Packet} {text : String}
    (sent : Nat → Emission) (log : List Nat) (exposed : Endpoint → Prop)
    (ok : openPacket v d p = some text)
    (sound : let envelopes := log.map (fun i => (sent i).envelope)
             SoundFor (v.ec p.envelope.header.sender) envelopes ∨
             SoundFor (v.pq p.verificationKey) envelopes)
    (correct : ∀ i ∈ log, RoundTrip v d (sent i))
    (secret : ∀ r, ¬exposed (endpoint p.envelope.header r)) :
    ∃ i ∈ log, (sent i).envelope = p.envelope ∧ (sent i).text = text ∧
      ¬Knows (traffic sent exposed) i (.payload i) := by
  obtain ⟨i, member, same⟩ := List.mem_map.mp
    (authentic_envelope (log.map (fun i => (sent i).envelope)) ok sound)
  obtain ⟨r, key, bytes, ev⟩ := release_iff.mp ok
  have equations := correct i member
  unfold RoundTrip at equations
  rw [same] at equations
  obtain ⟨unwrap, decrypt, decode⟩ := equations
  have keyEq := Option.some.inj ((unwrap r ev.route).symm.trans ev.unwrapped)
  rw [keyEq] at decrypt
  have bytesEq := Option.some.inj (decrypt.symm.trans ev.authenticated)
  rw [bytesEq] at decode
  refine ⟨i, member, same, Option.some.inj (decode.symm.trans ev.decoded), ?_⟩
  have safe : Private (traffic sent exposed) i := by
    change ∀ r, ¬exposed (endpoint (sent i).envelope.header r)
    rw [same]
    exact secret
  exact (confidentiality safe).1

end Serotine.V4
