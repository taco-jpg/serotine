import Serotine.Witness

/-!
Browser preview only. Project openV5 and Vault.commit to one durable journal
key in one installation. A trace ends when releaseV5 deletes that entry.
An anchor request can fail after the local transaction has committed.
-/
namespace Serotine.Preview

structure Context where
  owner : String
  peer : String
  device : String
  eventId : String
  outgoing : Bool
  trusted : List String
  localhost : Bool

/-- Fields of an attempted delivery. Boolean flags and the candidate text
are results of external checks on this packet, never assertions by its sender. -/
structure Input where
  version : Nat
  suite : String
  sender : String
  recipient : String
  source : String
  id : String
  targets : List String
  digest : String
  canonical : Bool
  vaultReady : Bool
  signedHeader : Bool
  binding : String
  headerBinding : String
  bodyDigest : String
  headerBody : String
  frameCount : Nat
  claim : Claim
  receipts : List Receipt
  verify : Verify
  rosterOK : Bool
  active : List String
  frameOK : Bool
  pqOpened : Bool
  secretSize : Nat
  classicalId : Option Nat
  pqId : Option Nat
  secretBinding : String
  authenticatedText : Option String
  transactionOK : Bool
  anchorOK : Bool

def Routed (c : Context) (p : Input) : Prop :=
  p.canonical = true ∧ p.vaultReady = true ∧ p.version = 5 ∧
  p.suite = "Serotine-v5/PQXDH-SPQR-1" ∧ p.id = c.eventId ∧
  p.sender = (if c.outgoing then c.owner else c.peer) ∧
  p.recipient = (if c.outgoing then c.peer else c.owner) ∧
  p.targets.length ≤ 7 ∧ c.device ∈ p.targets ∧ p.source ≠ c.device

def DirectoryOK (c : Context) (p : Input) : Prop :=
  p.rosterOK = true ∧ p.source ∈ p.active ∧ p.claim.address = p.sender ∧
  -- An active source entails a nonempty directory history.
  0 < p.claim.revision ∧
  ((c.trusted = [] ∧ c.localhost = true) ∨ Quorum c.trusted p.verify p.claim p.receipts)

def Checked (c : Context) (p : Input) : Prop :=
  p.signedHeader = true ∧ p.headerBinding = p.binding ∧ p.headerBody = p.bodyDigest ∧
  p.frameCount = p.targets.length ∧ DirectoryOK c p ∧ p.frameOK = true ∧
  p.pqOpened = true ∧ p.secretSize = 64 ∧ p.classicalId = p.pqId ∧
  p.secretBinding = p.binding

instance (c : Context) (p : Input) : Decidable (Routed c p) := by
  unfold Routed
  infer_instance
instance (c : Context) (p : Input) : Decidable (Checked c p) := by
  unfold Checked DirectoryOK
  infer_instance

structure Entry where
  digest : String
  text : String
  deriving DecidableEq

structure Journal where
  saved : Option Entry
  advances : Nat -- ghost count of committed ratchet transitions for this event
  deriving DecidableEq

def empty : Journal := ⟨none, 0⟩

/-- A cached hit still requires correct outer routing and an exact digest.
The anchor call follows the strict state + journal transaction. -/
def attempt (c : Context) (j : Journal) (p : Input) : Journal × Option String :=
  if Routed c p then
    match j.saved with
    | some e => (j, if e.digest = p.digest then some e.text else none)
    | none =>
      if Checked c p ∧ p.transactionOK = true then
        match p.authenticatedText with
        | some m =>
          (⟨some ⟨p.digest, m⟩, j.advances + 1⟩, if p.anchorOK then some m else none)
        | none => (j, none)
      else (j, none)
  else (j, none)

def Valid (c : Context) (j : Journal) : Prop :=
  match j.saved with
  | none => j.advances = 0
  | some e => j.advances = 1 ∧ ∃ p, Routed c p ∧ Checked c p ∧ p.transactionOK = true ∧
      p.authenticatedText = some e.text ∧ p.digest = e.digest

variable {c : Context} {j : Journal} {p : Input} {e : Entry}

theorem cached (saved : j.saved = some e) (c : Context) (p : Input) :
    attempt c j p =
      (j, if Routed c p ∧ e.digest = p.digest then some e.text else none) := by
  by_cases r : Routed c p <;> simp [attempt, r, saved]

theorem step_valid (h : Valid c j) (p : Input) : Valid c (attempt c j p).1 := by
  cases s : j.saved with
  | some e => rw [cached s]; exact h
  | none =>
    have zero : j.advances = 0 := by simpa [Valid, s] using h
    by_cases r : Routed c p
    · by_cases ok : Checked c p ∧ p.transactionOK = true
      · cases msg : p.authenticatedText with
        | none => simpa [attempt, r, s, ok, msg] using h
        | some m =>
          simp only [attempt, r, s, ok, msg, if_true, Valid]
          exact ⟨congrArg Nat.succ zero, p, r, ok.1, ok.2, msg, rfl⟩
      · simpa [attempt, r, s, ok] using h
    · simpa [attempt, r] using h

inductive Trace (c : Context) : Journal → Prop where
  | start : Trace c empty
  | step {j : Journal} (p : Input) : Trace c j → Trace c (attempt c j p).1

theorem trace_valid (h : Trace c j) : Valid c j := by
  induction h with
  | start => rfl
  | step p _ ih => exact step_valid ih p

theorem at_most_once (h : Trace c j) : j.advances ≤ 1 := by
  have inv := trace_valid h
  unfold Valid at inv
  split at inv <;> omega

theorem recorded {m : String} (ok : (attempt c j p).2 = some m) :
    Routed c p ∧ (attempt c j p).1.saved = some ⟨p.digest, m⟩ := by
  unfold attempt at *
  split
  · rename_i r
    rw [if_pos r] at ok
    cases s : j.saved with
    | some entry =>
      by_cases eq : entry.digest = p.digest
      · simp [s, eq] at ok
        exact ⟨r, by simp [s, ← eq, ← ok]⟩
      · simp [s, eq] at ok
    | none =>
      by_cases checks : Checked c p ∧ p.transactionOK = true
      · cases msg : p.authenticatedText <;> cases a : p.anchorOK <;>
          simp [s, checks, msg, a] at ok ⊢
        exact ⟨r, ok⟩
      · simp [s, checks] at ok
  · rename_i r
    simp [r] at ok

/-- Every returned text, including a cache hit, traces back to one locally
committed and checked delivery with the same packet digest. -/
theorem release_origin {m : String} (history : Trace c j)
    (ok : (attempt c j p).2 = some m) :
    ∃ q, Routed c q ∧ Checked c q ∧ q.transactionOK = true ∧
      q.authenticatedText = some m ∧ q.digest = p.digest := by
  have inv := step_valid (trace_valid history) p
  unfold Valid at inv
  rw [(recorded ok).2] at inv
  exact inv.2

theorem witnessed_origin {m : String} (history : Trace c j)
    (ok : (attempt c j p).2 = some m) (configured : c.trusted ≠ []) :
    ∃ q : Input, q.digest = p.digest ∧ q.authenticatedText = some m ∧ q.source ∈ q.active ∧
      Quorum c.trusted q.verify q.claim q.receipts := by
  obtain ⟨q, _, checks, _, textEq, digestEq⟩ := release_origin history ok
  have directory := checks.2.2.2.2.1
  obtain ⟨_, active, _, _, localOnly | quorum⟩ := directory
  · exact False.elim (configured localOnly.1)
  · exact ⟨q, digestEq, textEq, active, quorum⟩

/-- A lost anchor acknowledgement cannot cause a second committed advance.
This describes the durable local effect even when the caller saw an error. -/
theorem anchor_failure {m : String} (fresh : j.saved = none)
    (route : Routed c p) (checked : Checked c p)
    (opened : p.authenticatedText = some m) (stored : p.transactionOK = true)
    (failed : p.anchorOK = false) :
    attempt c j p = (⟨some ⟨p.digest, m⟩, j.advances + 1⟩, none) := by
  simp [attempt, route, fresh, checked, opened, stored, failed]

end Serotine.Preview
