import Serotine.Envelope

/-!
Ideal v4 confidentiality. An unbounded family of honest emissions uses fresh
content keys and independent shared secrets in the two slots. The protected
payload is a fresh, private atom. Public data (including packet metadata,
lengths and signature bytes) is available without restriction.
-/
namespace Serotine.V4.Symbolic

abbrev Endpoint := String × String -- address and bundle fingerprint

def endpoint (h : Header) : Role → Endpoint
  | .to => (h.recipient, h.recipientId)
  | .sent => (h.sender, h.senderId)

inductive Term where
  | publicData (s : String)
  | privateKey (who : Endpoint)
  | shared (n : Nat) (role : Role)
  | contentKey (n : Nat)
  | payload (n : Nat)
  | pair (x y : Term)
  | encapsulate (who : Endpoint) (secret : Term)
  | derive (secret : Term) (info : WrapInput)
  | cipher (key value : Term) (auth : Option AAD)

open Term

def keySlot (h : Header) (n : Nat) (r : Role) : Term :=
  pair (encapsulate (endpoint h r) (shared n r))
    (cipher (derive (shared n r) (wrapInput h r)) (contentKey n) none)

def wire (h : Header) (n : Nat) : Term :=
  pair (pair (keySlot h n .to) (keySlot h n .sent))
    (cipher (contentKey n) (payload n) (some (aad h)))

structure World where
  header : Nat → Header
  exposed : Endpoint → Prop

/-- Least closure under observation, construction, projection and opening.
The observer may additionally obtain every *other* packet's secrets. -/
inductive Knows (w : World) (target : Nat) : Term → Prop where
  | publicInfo (s : String) : Knows w target (publicData s)
  | leak {who : Endpoint} : w.exposed who → Knows w target (privateKey who)
  | observe (n : Nat) : Knows w target (wire (w.header n) n)
  | otherKey {n : Nat} : n ≠ target → Knows w target (contentKey n)
  | otherShared {n : Nat} (r : Role) : n ≠ target → Knows w target (shared n r)
  | otherText {n : Nat} : n ≠ target → Knows w target (payload n)
  | join {x y : Term} : Knows w target x → Knows w target y → Knows w target (pair x y)
  | left {x y : Term} : Knows w target (pair x y) → Knows w target x
  | right {x y : Term} : Knows w target (pair x y) → Knows w target y
  | enclose {s : Term} (who : Endpoint) :
      Knows w target s → Knows w target (encapsulate who s)
  | decap {s : Term} {who : Endpoint} :
      Knows w target (encapsulate who s) → Knows w target (privateKey who) → Knows w target s
  | kdf {s : Term} (i : WrapInput) : Knows w target s → Knows w target (derive s i)
  | encrypt {k x : Term} (a : Option AAD) :
      Knows w target k → Knows w target x → Knows w target (cipher k x a)
  | decrypt {k x : Term} {a : Option AAD} :
      Knows w target (cipher k x a) → Knows w target k → Knows w target x

/-- A closed invariant on the term algebra. A ciphertext only needs a
protected value when the key itself is available to the observer. -/
def Protected (w : World) (t : Nat) : Term → Prop
  | .publicData _ => True
  | .privateKey x => w.exposed x
  | .shared n _ | .contentKey n | .payload n => n ≠ t
  | .pair x y => Protected w t x ∧ Protected w t y
  | .encapsulate who s => w.exposed who → Protected w t s
  | .derive s _ => Protected w t s
  | .cipher key x _ => Protected w t key → Protected w t x

def Private (w : World) (t : Nat) : Prop :=
  ∀ r, ¬w.exposed (endpoint (w.header t) r)

theorem wire_protected {w : World} {t : Nat} (safe : Private w t) (n : Nat) :
    Protected w t (wire (w.header n) n) := by
  by_cases h : n = t
  · subst n
    simp [wire, keySlot, Protected, safe .to, safe .sent]
  · simp [wire, keySlot, Protected, h]

theorem closed {w : World} {t : Nat} {x : Term}
    (safe : Private w t) (hx : Knows w t x) : Protected w t x := by
  induction hx with
  | publicInfo => trivial
  | leak h | otherKey h | otherShared _ h | otherText h => exact h
  | observe n => exact wire_protected safe n
  | join _ _ hx hy => exact ⟨hx, hy⟩
  | left _ h => exact h.1
  | right _ h => exact h.2
  | enclose _ _ h | encrypt _ _ _ _ h => exact fun _ => h
  | decap _ _ h hk | decrypt _ _ h hk => exact h hk
  | kdf _ _ h => exact h

theorem confidentiality {w : World} {t : Nat} (safe : Private w t) :
    ¬Knows w t (payload t) ∧ ¬Knows w t (contentKey t) ∧
    ∀ r, ¬Knows w t (shared t r) := by
  refine ⟨fun h => ?_, fun h => ?_, fun _ h => ?_⟩ <;>
    exact (show t ≠ t from closed safe h) rfl

/-- Non-vacuity and the exact scope of both v4 copies. An authorized reader
with either private key can recover the payload in the same model. -/
theorem reader {w : World} {t : Nat} (r : Role)
    (hasKey : w.exposed (endpoint (w.header t) r)) : Knows w t (payload t) := by
  have packet : Knows w t (wire (w.header t) t) := .observe t
  have both := Knows.left packet
  have chosen : Knows w t (keySlot (w.header t) t r) := by
    cases r with
    | to => exact both.left
    | sent => exact both.right
  have secret := chosen.left.decap (.leak hasKey)
  have key := chosen.right.decrypt (secret.kdf (wrapInput (w.header t) r))
  exact packet.right.decrypt key

theorem payload_iff (w : World) (t : Nat) :
    Knows w t (payload t) ↔ ∃ r, w.exposed (endpoint (w.header t) r) := by
  constructor
  · intro h
    apply Classical.byContradiction
    intro noKey
    exact (confidentiality (w := w) (t := t) (fun r hr => noKey ⟨r, hr⟩)).1 h
  · rintro ⟨r, hr⟩
    exact reader r hr

end Serotine.V4.Symbolic
