import Std

/-!
The v5 preview counts distinct trusted signers of one exact directory claim.
A successful provider result includes parsing, time and signature validation.
The build configuration requires a duplicate-free list of trusted keys.
-/
namespace Serotine.Preview

structure Claim where
  address : String
  revision : Nat
  head : String
  binding : String
  deriving DecidableEq

structure Receipt where
  signer : String
  raw : String

abbrev Verify := Claim → Receipt → Bool

def credited (verify : Verify) (c : Claim) (rs : List Receipt) (k : String) : Bool :=
  rs.any fun r => r.signer == k && verify c r

/-- Count each configured key once, independently of receipt multiplicity.
The Nodup check comes from crates/serotine-build/src/config.rs. -/
def Quorum (trusted : List String) (verify : Verify) (c : Claim) (rs : List Receipt) : Prop :=
  trusted.Nodup ∧ 2 ≤ trusted.length ∧ trusted.length ≤ 8 ∧ rs.length ≤ 8 ∧
  trusted.length < 2 * trusted.countP (credited verify c rs)

instance (t : List String) (v : Verify) (c : Claim) (rs : List Receipt) :
    Decidable (Quorum t v c rs) := by unfold Quorum; infer_instance

theorem counted_iff (v : Verify) (c : Claim) (rs : List Receipt) (k : String) :
    credited v c rs k = true ↔ ∃ r ∈ rs, r.signer = k ∧ v c r = true := by
  simp [credited]

theorem duplicate_vote (v : Verify) (c : Claim) (rs : List Receipt)
    (r : Receipt) (inList : r ∈ rs) (t : List String) :
    t.countP (credited v c (r :: rs)) = t.countP (credited v c rs) := by
  have same : credited v c (r :: rs) = credited v c rs := by
    funext k
    apply Bool.eq_iff_iff.mpr
    rw [counted_iff, counted_iff]
    constructor
    · rintro ⟨a, mem, good⟩
      rcases List.mem_cons.mp mem with rfl | old
      · exact ⟨_, inList, good⟩
      · exact ⟨_, old, good⟩
    · rintro ⟨a, ha, good⟩
      exact ⟨a, List.mem_cons_of_mem _ ha, good⟩
  rw [same]

theorem disjoint_count (t : List String) (a b : String → Bool)
    (disjoint : ∀ k ∈ t, a k = true → b k ≠ true) :
    t.countP a + t.countP b ≤ t.length := by
  induction t with
  | nil => simp
  | cons k tail ih =>
    have here := disjoint k (by simp)
    have rest := ih (fun j h => disjoint j (List.mem_cons_of_mem _ h))
    simp only [List.countP_cons, List.length_cons]
    cases ha : a k <;> cases hb : b k <;> simp [ha, hb] at here ⊢ <;> omega

variable {t : List String} {v : Verify} {c d : Claim} {xs ys : List Receipt}

theorem intersection (hc : Quorum t v c xs) (hd : Quorum t v d ys) :
    ∃ k ∈ t, credited v c xs k = true ∧ credited v d ys k = true := by
  apply Classical.byContradiction
  intro no
  have bound := disjoint_count t (credited v c xs) (credited v d ys)
    (fun k hk a b => no ⟨k, hk, a, b⟩)
  unfold Quorum at hc hd
  omega

/-- A witness has one persistent head and key binding for an account at
a revision. This is a trust assumption about verified receipts. -/
def Consistent (t : List String) (v : Verify) : Prop :=
  ∀ (c d : Claim) (r s : Receipt), r.signer ∈ t → r.signer = s.signer →
    c.address = d.address → c.revision = d.revision →
    v c r = true → v d s = true → c.head = d.head ∧ c.binding = d.binding

theorem directory_agreement (honest : Consistent t v)
    (hc : Quorum t v c xs) (hd : Quorum t v d ys)
    (account : c.address = d.address) (revision : c.revision = d.revision) :
    c.head = d.head ∧ c.binding = d.binding := by
  obtain ⟨k, trusted, a, b⟩ := intersection hc hd
  obtain ⟨r, _, hr, validR⟩ := (counted_iff _ _ _ _).mp a
  obtain ⟨s, _, hs, validS⟩ := (counted_iff _ _ _ _).mp b
  exact honest c d r s (hr.symm ▸ trusted) (hr.trans hs.symm) account revision validR validS

end Serotine.Preview
