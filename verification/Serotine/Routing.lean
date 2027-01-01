import Serotine.Envelope

/-!
The same expressions produce Rust source and Lean values for the small
direction/identity guard in inspect_classical_packet. This checks the guard
under the given field mapping. The surrounding parser is outside the proof.
-/
namespace Serotine.V4.Routing

structure Expr (α : Type) where
  src : String
  val : α

def cmp {α : Type} [BEq α] (l r : Expr α) : Expr Bool :=
  ⟨l.src ++ " == " ++ r.src, l.val == r.val⟩
def ne {α : Type} [BEq α] (l r : Expr α) : Expr Bool :=
  ⟨l.src ++ " != " ++ r.src, l.val != r.val⟩
def both (l r : Expr Bool) : Expr Bool :=
  ⟨l.src ++ " && " ++ r.src, l.val && r.val⟩
def either (l r : Expr Bool) : Expr Bool :=
  ⟨l.src ++ " || " ++ r.src, l.val || r.val⟩
def neg (e : Expr Bool) : Expr Bool := ⟨"!" ++ e.src, !e.val⟩
def group (e : Expr Bool) : Expr Bool := ⟨"(" ++ e.src ++ ")", e.val⟩
def optionText (s : String) : Expr (Option String) :=
  ⟨"Some(\"" ++ s ++ "\")", some s⟩

def route (d : Device) (h : Header) : Expr (Option Role) :=
  let dir : Expr (Option String) := ⟨"direction", match d.direction with
    | .incoming => some "incoming"
    | .outgoing => some "outgoing"
    | .either => none⟩
  let owner : Expr String := ⟨"owner", d.owner⟩
  let peer : Expr String := ⟨"peer", d.peer⟩
  let localId : Expr String := ⟨"local_id", d.localId⟩
  let sender : Expr String := ⟨"sender", h.sender⟩
  let recipient : Expr String := ⟨"recipient", h.recipient⟩
  let i := both (both (ne dir (optionText "outgoing")) (cmp recipient owner)) (cmp sender peer)
  let o := both (both (ne dir (optionText "incoming")) (cmp recipient peer)) (cmp sender owner)
  let inc : Expr Bool := ⟨"incoming", i.val⟩
  let out : Expr Bool := ⟨"outgoing", o.val⟩
  let neither := group (both (neg inc) (neg out))
  let wrongTo := group (both inc (ne ⟨"recipient_id", h.recipientId⟩ localId))
  let wrongFrom := group (both out (ne ⟨"sender_id", h.senderId⟩ localId))
  let reject := either (either neither wrongTo) wrongFrom
  ⟨"let incoming = " ++ i.src ++ ";\n    let outgoing = " ++ o.src ++
      ";\n    if " ++ reject.src ++ " {\n        return Err(INVALID);\n    }",
    if reject.val then none else some (if inc.val then .to else .sent)⟩

def guardText : String :=
  let blank : Slot := ⟨"", ""⟩
  (route ⟨"", "", "", .either, none⟩ ⟨"", 4, "", "", "", "", "", "", blank, blank⟩).src

theorem text_independent (d : Device) (h : Header) : (route d h).src = guardText := by
  rfl

theorem agreement (d : Device) (h : Header) : (route d h).val = select d h := by
  rcases d with ⟨_, _, _, dir, _⟩
  cases dir <;> rfl

theorem specification (d : Device) (h : Header) (r : Role) :
    (route d h).val = some r ↔ Matches d h r := by
  rw [agreement, select_iff]

end Serotine.V4.Routing
