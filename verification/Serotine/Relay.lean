import Std

/-!
The projection of serotine-core::auth::authorize onto RequestNonce.
Time is in milliseconds. Monotone timestamps are a trace hypothesis, never
a hidden rejection check. The log is ghost state absent from the relay.
-/
namespace Serotine.Relay

abbrev NonceKey := String × String  -- (publicKey, nonce), independent of action
abbrev Rows := NonceKey → Option Int
def window : Int := 60000

structure Ticket where
  key : NonceKey
  signedAt : Int
  deriving DecidableEq, Repr

structure Attempt where
  now : Int
  ticket : Ticket
  action : String
  wellFormed : Bool
  signatureOK : Bool
  retired : Bool
  /-- Rows selected for cleanup. Also covers partial cleanup and no cleanup. -/
  selected : NonceKey → Bool

def Valid (a : Attempt) : Prop :=
  a.wellFormed = true ∧ a.signatureOK = true ∧
  (a.action = "identity:retire" ∨ a.retired = false) ∧
  -window ≤ a.now - a.ticket.signedAt ∧ a.now - a.ticket.signedAt ≤ window

instance (a : Attempt) : Decidable (Valid a) := by unfold Valid; infer_instance

def expiry (a : Attempt) : Int := max a.now a.ticket.signedAt + window

def prune (rows : Rows) (a : Attempt) : Rows := fun key =>
  match rows key with
  | none => none
  | some deadline => if a.selected key ∧ deadline < a.now then none else some deadline

def insert (rows : Rows) (a : Attempt) : Rows := fun key =>
  if key = a.ticket.key then some (expiry a) else rows key

structure State where
  now : Int
  rows : Rows
  accepted : List Ticket

/-- Model one check with optional independent collection. A unique insert
is the authorization point. Downstream operations may still refuse it. -/
def step (s : State) (a : Attempt) : State :=
  let rows := prune s.rows a
  if Valid a ∧ rows a.ticket.key = none then
    ⟨a.now, insert rows a, a.ticket :: s.accepted⟩
  else
    ⟨a.now, rows, s.accepted⟩

theorem authorized_iff (s : State) (a : Attempt) :
    (step s a).accepted = a.ticket :: s.accepted ↔
    Valid a ∧ prune s.rows a a.ticket.key = none := by
  unfold step
  dsimp only
  split
  · simp_all
  · simp_all

/-- The signed timestamp and the service clock in the JS safe-integer
range make Rust's i64 subtraction, absolute value, rounding and expiry safe. -/
theorem clock_arithmetic (now stamp : Int)
    (hn : -9007199254740991 ≤ now ∧ now ≤ 9007199254740991)
    (hs : -9007199254740991 ≤ stamp ∧ stamp ≤ 9007199254740991) :
    -9223372036854775808 < now - stamp ∧
    (now - stamp).natAbs + 30000 ≤ 9223372036854775807 ∧
    -9223372036854775808 ≤ max now stamp + window ∧
    max now stamp + window ≤ 9223372036854775807 := by
  unfold window
  omega

/-- Every accepted ticket is still covered until its last valid millisecond.
The bound uses the signed time even for requests dated in the future. -/
def Covered (now : Int) (rows : Rows) (log : List Ticket) : Prop :=
  ∀ t ∈ log, now ≤ t.signedAt + window →
    ∃ deadline, rows t.key = some deadline ∧ t.signedAt + window ≤ deadline

def Safe (s : State) : Prop := s.accepted.Nodup ∧ Covered s.now s.rows s.accepted

theorem prune_covered (s : State) (a : Attempt) (order : s.now ≤ a.now)
    (cover : Covered s.now s.rows s.accepted) :
    Covered a.now (prune s.rows a) s.accepted := by
  intro t ht live
  obtain ⟨deadline, row, bound⟩ := cover t ht (by omega)
  exact ⟨deadline, by simp [prune, row, show ¬ deadline < a.now by omega], bound⟩

theorem step_safe (s : State) (a : Attempt) (order : s.now ≤ a.now)
    (h : Safe s) : Safe (step s a) := by
  have cover := prune_covered s a order h.2
  have fresh : a.ticket.signedAt + window ≤ expiry a :=
    by unfold expiry; omega
  unfold step
  dsimp only
  split
  · rename_i ok
    have different : ∀ t ∈ s.accepted, a.now ≤ t.signedAt + window →
        t.key ≠ a.ticket.key := by
      intro t ht live same
      obtain ⟨deadline, row, _⟩ := cover t ht live
      rw [same, ok.2] at row
      contradiction
    have valid := ok.1
    unfold Valid at valid
    have live : a.now ≤ a.ticket.signedAt + window := by omega
    refine ⟨List.nodup_cons.mpr ⟨fun mem => different _ mem live rfl, h.1⟩, ?_⟩
    intro t ht within
    rcases List.mem_cons.mp ht with rfl | old
    · exact ⟨expiry a, by simp [insert], fresh⟩
    · obtain ⟨deadline, row, bound⟩ := cover t old within
      exact ⟨deadline, by simp [insert, different t old within, row], bound⟩
  · exact ⟨h.1, cover⟩

/-- Other actions may use the same table. A live nonce blocks all of them. -/
theorem live_nonce_blocks (s : State) (a : Attempt) (t : Ticket)
    (h : Safe s) (order : s.now ≤ a.now) (used : t ∈ s.accepted)
    (same : a.ticket.key = t.key) (live : a.now ≤ t.signedAt + window) :
    (step s a).accepted = s.accepted := by
  obtain ⟨deadline, row, _⟩ := prune_covered s a order h.2 t used live
  simp [step, same, row]

inductive Reachable : State → Prop where
  | start (now : Int) (rows : Rows) : Reachable ⟨now, rows, []⟩
  | next {s : State} (a : Attempt) : Reachable s → s.now ≤ a.now → Reachable (step s a)

theorem no_replay {s : State} (h : Reachable s) :
    s.accepted.Nodup ∧ Covered s.now s.rows s.accepted := by
  induction h with
  | start => simp [Covered]
  | next a _ order ih => exact step_safe _ a order ih

end Serotine.Relay
