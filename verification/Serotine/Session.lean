import Std

/-!
Experimental native v5, one receiving direction of one established session.
The map of skipped keys is projected to its distinct indices. Provider and
fragment validation results are inputs. We allow arbitrary results, including
spurious successes, when proving that indices cannot be consumed twice.
-/
namespace Serotine.V5

def maxSkip : Nat := 128
def maxCounter : Nat := 4294967295
def maxText : Nat := 48000
def maxExtra : Nat := 800
def overhead : Nat := 1 + 16 + 12 + 15 + 16 + 16
def maxExtension := maxExtra - overhead
def partCost : Nat := 1 + 545

structure Window where
  epoch : Nat
  previous : Nat
  next : Nat
  skipped : List Nat
  deriving Repr, DecidableEq

def initial : Window := ⟨0, 0, 0, []⟩
abbrev Id := Nat × Nat

structure Frame where
  epoch : Nat
  previous : Nat
  index : Nat
  version : Nat := 5
  destinationOK : Bool := true
  kind : Nat := 1
  recordLen : Nat := overhead
  extensionLen : Nat := 0
  headerOK : Bool := true
  bodyOK : Bool := true
  partOK : Bool := true
  finalReply : Bool := false
  deriving Repr

def Frame.id (f : Frame) : Id := (f.epoch, f.index)

/-- Shape checked on load, with the Rust u32 ranges made explicit. -/
structure Valid (w : Window) : Prop where
  epochBound : w.epoch ≤ maxCounter
  previousBound : w.previous ≤ maxCounter
  nextBound : w.next ≤ maxCounter
  capacity : w.skipped.length ≤ maxSkip
  unique : w.skipped.Nodup
  below : ∀ i ∈ w.skipped, i < w.next

theorem initial_valid : Valid initial := by
  constructor <;> simp [initial]

def Checks (w : Window) (f : Frame) : Prop :=
  f.version = 5 ∧ f.destinationOK = true ∧ f.headerOK = true ∧
  f.epoch = w.epoch ∧ f.previous = w.previous ∧ 1 ≤ f.kind ∧ f.kind ≤ 3 ∧
  overhead ≤ f.recordLen ∧ f.recordLen ≤ maxText + maxExtra ∧
  f.extensionLen ≤ maxExtension ∧ overhead + f.extensionLen ≤ f.recordLen ∧
  f.recordLen - overhead - f.extensionLen ≤ maxText ∧ f.index < maxCounter ∧
  f.bodyOK = true ∧ f.partOK = true ∧
  (f.kind ≠ 1 → f.index = w.next ∧ w.skipped = [] ∧ partCost ≤ f.extensionLen) ∧
  (f.finalReply = true → f.kind = 3 ∧ w.epoch < maxCounter)

instance (w : Window) (f : Frame) : Decidable (Checks w f) := by
  unfold Checks
  infer_instance

def Available (w : Window) (i : Nat) : Prop :=
  if i < w.next then i ∈ w.skipped else i - w.next ≤ maxSkip - w.skipped.length

instance (w : Window) (i : Nat) : Decidable (Available w i) := by
  unfold Available
  infer_instance

def rotate (w : Window) (previous : Nat) : Window := ⟨w.epoch + 1, previous, 0, []⟩

/-- The range ends just before the accepted index. -/
def advance (w : Window) (i : Nat) : Window :=
  if i < w.next then { w with skipped := w.skipped.erase i }
  else { w with next := i + 1, skipped := w.skipped ++ List.range' w.next (i - w.next) }

def receive (w : Window) (f : Frame) : Option Window :=
  if Checks w f ∧ Available w f.index then
    some (if f.finalReply then rotate w (f.index + 1) else advance w f.index)
  else none

/-- Rejected receives commit no staged window. -/
def commit (w : Window) (f : Frame) := (receive w f).getD w

theorem accept_iff {w : Window} {f : Frame} {v : Window} :
    receive w f = some v ↔ Checks w f ∧ Available w f.index ∧
      (if f.finalReply then rotate w (f.index + 1) else advance w f.index) = v := by
  unfold receive
  split <;> simp_all

theorem failed_auth (w : Window) (f : Frame)
    (bad : f.headerOK = false ∨ f.bodyOK = false ∨ f.partOK = false) :
    receive w f = none ∧ commit w f = w := by
  have stop : ¬Checks w f := by
    intro h
    unfold Checks at h
    rcases bad with a | a | a <;> simp_all
  simp [commit, receive, stop]

theorem size_budget (w : Window) (f : Frame) (h : Checks w f) :
    f.recordLen - overhead - f.extensionLen ≤ 48000 ∧
    overhead + f.extensionLen ≤ 800 ∧
    (f.kind ≠ 1 → f.extensionLen - partCost ≤ 178) := by
  unfold Checks maxExtension maxText overhead maxExtra partCost at *
  omega

/-- A consumed index is either retired by a refresh or below the current
high-water mark and absent from the map of unconsumed skipped keys. -/
def Consumed (w : Window) (k : Id) : Prop :=
  k.1 < w.epoch ∨ (k.1 = w.epoch ∧ k.2 < w.next ∧ k.2 ∉ w.skipped)

theorem rotate_valid {w : Window} {p : Nat}
    (epoch : w.epoch < maxCounter) (prev : p ≤ maxCounter) : Valid (rotate w p) := by
  constructor
  · exact epoch
  · exact prev
  · exact Nat.zero_le _
  · exact Nat.zero_le _
  · exact List.nodup_nil
  · simp [rotate]

theorem rotate_preserves {w : Window} {k : Id} (p : Nat) (h : Consumed w k) :
    Consumed (rotate w p) k := by
  unfold Consumed rotate at *
  dsimp only
  left
  omega

theorem advance_valid {w : Window} {i : Nat} (h : Valid w) (limit : i < maxCounter)
    (room : Available w i) : Valid (advance w i) := by
  unfold advance
  split
  · exact ⟨h.epochBound, h.previousBound, h.nextBound,
      Nat.le_trans List.length_erase_le h.capacity, h.unique.erase i,
      fun n hn => h.below n (List.mem_of_mem_erase hn)⟩
  · rename_i ahead
    rw [Available, if_neg ahead] at room
    refine ⟨h.epochBound, h.previousBound, limit, ?_, ?_, ?_⟩
    · have := h.capacity
      simp only [List.length_append, List.length_range']
      omega
    · refine List.pairwise_append.mpr ⟨h.unique, List.nodup_range' 1, ?_⟩
      intro a ha b hb
      have := h.below a ha
      rw [List.mem_range'_1] at hb
      exact Nat.ne_of_lt (Nat.lt_of_lt_of_le this hb.1)
    · intro n hn
      rcases List.mem_append.mp hn with old | added
      · have := h.below n old
        dsimp only
        omega
      · rw [List.mem_range'_1] at added
        dsimp only
        omega

theorem available_unused {w : Window} {i : Nat} (room : Available w i) :
    ¬Consumed w (w.epoch, i) := by
  simp only [Consumed, Nat.lt_irrefl, false_or, true_and]
  rintro ⟨lt, absent⟩
  rw [Available, if_pos lt] at room
  exact absent room

/-- Exact set equality. Every still-pending old or newly skipped message
remains pending. Only this one index is consumed. -/
theorem advance_exact {w : Window} (h : Valid w) (i : Nat) (k : Id) :
    Consumed (advance w i) k ↔ Consumed w k ∨ k = (w.epoch, i) := by
  rcases k with ⟨e, j⟩
  by_cases current : e = w.epoch
  · subst e
    by_cases late : i < w.next
    · by_cases same : j = i
      · subst j
        simp [Consumed, advance, late, h.unique.not_mem_erase]
      · simp [Consumed, advance, late, List.mem_erase_of_ne same, same]
    · have stop : w.next + (i - w.next) = i := by omega
      by_cases old : j < w.next
      · have smaller : j < i := by omega
        simp [Consumed, advance, late, old, List.mem_range'_1, stop,
          Nat.ne_of_lt smaller, show j < i + 1 by omega, show ¬w.next ≤ j by omega]
      · have absent : j ∉ w.skipped := fun hj => old (h.below j hj)
        simp [Consumed, advance, late, old, List.mem_range'_1, stop,
          absent, show w.next ≤ j by omega]
        omega
  · unfold advance
    split <;> simp [Consumed, current]


structure Progress (w v : Window) (k : Id) : Prop where
  valid : Valid v
  unused : ¬Consumed w k
  used : Consumed v k
  retains : ∀ a, Consumed w a → Consumed v a

theorem delivery {w v : Window} {f : Frame}
    (h : Valid w) (ok : receive w f = some v) : Progress w v f.id := by
  obtain ⟨checks, room, rfl⟩ := accept_iff.mp ok
  obtain ⟨_, _, _, epoch, _, _, _, _, _, _, _, _, limit, _, _, _, finish⟩ := checks
  rw [Frame.id, epoch]
  split
  · rename_i last
    refine ⟨rotate_valid (finish last).2 limit, available_unused room, ?_,
      fun _ => rotate_preserves _⟩
    exact Or.inl (Nat.lt_succ_self w.epoch)
  · exact ⟨advance_valid h limit room, available_unused room,
      (advance_exact h _ _).mpr (.inr rfl),
      fun _ old => (advance_exact h _ _).mpr (.inl old)⟩

/-- The log is ghost state in reverse delivery order. A responder can
also change epoch by *sending* its last reply. Other sends stutter here. -/
inductive Trace : Window → List Id → Prop where
  | start {w : Window} : Valid w → Trace w []
  | accepted {w v : Window} {log : List Id} {f : Frame} :
      Trace w log → receive w f = some v → Trace v (f.id :: log)
  | rejected {w : Window} {log : List Id} {f : Frame} :
      Trace w log → receive w f = none → Trace (commit w f) log
  | sentLast {w : Window} {log : List Id} :
      Trace w log → w.epoch < maxCounter → Trace (rotate w w.next) log

theorem trace_safety {w : Window} {log : List Id} (t : Trace w log) :
    Valid w ∧ log.Nodup ∧ ∀ k ∈ log, Consumed w k := by
  induction t with
  | start hw => exact ⟨hw, List.nodup_nil, by simp⟩
  | accepted _ ok ih =>
    have p := delivery ih.1 ok
    refine ⟨p.valid, List.nodup_cons.mpr ⟨fun h => p.unused (ih.2.2 _ h), ih.2.1⟩, ?_⟩
    intro k mem
    rcases List.mem_cons.mp mem with rfl | earlier
    · exact p.used
    · exact p.retains _ (ih.2.2 k earlier)
  | rejected _ refusal ih => simpa [commit, refusal] using ih
  | sentLast _ bound ih =>
    exact ⟨rotate_valid bound ih.1.nextBound, ih.2.1,
      fun k mem => rotate_preserves _ (ih.2.2 k mem)⟩

/-- Even new bytes and successful provider flags cannot re-use an ID. -/
theorem replay_rejected {w : Window} {log : List Id} {f : Frame}
    (t : Trace w log) (prior : f.id ∈ log) : receive w f = none := by
  have safe := trace_safety t
  cases res : receive w f with
  | none => rfl
  | some v => exact False.elim ((delivery safe.1 res).unused (safe.2.2 _ prior))

end Serotine.V5
