import Std

/-!
Serotine v4. The boundary is the decoded packet. The typed tuples below are
the fields before JSON, base64 and hashing. Their concrete encoders and the
cryptographic providers are outside this model.
-/
namespace Serotine.V4

def suite := "Serotine-v4/ML-KEM-1024-P384/HKDF-SHA512/A256KW/A256GCM/ML-DSA-87/ECDSA-P256"

inductive Direction | incoming | outgoing | either
  deriving DecidableEq, Repr
inductive Role | to | sent
  deriving DecidableEq, Repr

structure Device where
  owner : String
  localId : String
  peer : String
  direction : Direction
  priorPin : Option String
  deriving Repr

structure Slot where
  encapsulation : String
  wrapped : String
  deriving DecidableEq, Repr

structure Header where
  suiteName : String
  version : Nat
  sender : String
  recipient : String
  senderId : String
  recipientId : String
  iv : String
  binding : String
  toSlot : Slot
  sentSlot : Slot
  deriving DecidableEq, Repr

structure Envelope where
  header : Header
  ciphertext : String
  deriving DecidableEq, Repr

structure Packet where
  envelope : Envelope
  verificationKey : String
  kemKey : String
  ecSignature : String
  pqSignature : String

abbrev Context := String × Nat × List String
abbrev AAD := String × Context × List String
abbrev Transcript := String × String × AAD × String
abbrev WrapInput := String × Role × Context × String

def context (h : Header) : Context :=
  (h.suiteName, h.version, [h.sender, h.recipient, h.senderId, h.recipientId, h.iv])

def aad (h : Header) : AAD :=
  ("payload", context h, [h.binding, h.toSlot.encapsulation, h.toSlot.wrapped,
    h.sentSlot.encapsulation, h.sentSlot.wrapped])

def signed (e : Envelope) : Transcript :=
  (suite, "signed packet", aad e.header, e.ciphertext)

def slot (h : Header) : Role → Slot
  | .to => h.toSlot
  | .sent => h.sentSlot

def peerId (h : Header) : Role → String
  | .to => h.senderId
  | .sent => h.recipientId

def wrapInput (h : Header) (r : Role) : WrapInput :=
  ("key wrap", r, context h, (slot h r).encapsulation)

theorem wraps_distinct (a b : Header) : wrapInput a .to ≠ wrapInput b .sent := by
  simp [wrapInput]

/-- Binding both slots matters even when the reader uses only one of them. -/
theorem signed_injective {e f : Envelope} (same : signed e = signed f) : e = f := by
  rcases e with ⟨⟨_, _, _, _, _, _, _, _, ⟨_, _⟩, ⟨_, _⟩⟩, _⟩
  rcases f with ⟨⟨_, _, _, _, _, _, _, _, ⟨_, _⟩, ⟨_, _⟩⟩, _⟩
  simp only [signed, aad, context, Prod.mk.injEq, List.cons.injEq] at same
  simp_all

def incoming (d : Device) (h : Header) : Bool :=
  d.direction != .outgoing && h.recipient == d.owner && h.sender == d.peer

def outgoing (d : Device) (h : Header) : Bool :=
  d.direction != .incoming && h.recipient == d.peer && h.sender == d.owner

/-- Mirrors inspect_classical_packet and inspectLegacy, including self-chat. -/
def select (d : Device) (h : Header) : Option Role :=
  let i := incoming d h
  let o := outgoing d h
  if (!i && !o) || (i && h.recipientId != d.localId) || (o && h.senderId != d.localId)
  then none else some (if i then .to else .sent)

def Matches (d : Device) (h : Header) (r : Role) : Prop :=
  (incoming d h = true → h.recipientId = d.localId) ∧
  (outgoing d h = true → h.senderId = d.localId) ∧
  match r with
  | .to => d.direction ≠ .outgoing ∧ h.recipient = d.owner ∧ h.sender = d.peer
  | .sent => d.direction ≠ .incoming ∧ h.recipient = d.peer ∧ h.sender = d.owner ∧
      incoming d h = false

theorem select_iff (d : Device) (h : Header) (r : Role) :
    select d h = some r ↔ Matches d h r := by
  have hi : (d.direction ≠ .outgoing ∧ h.recipient = d.owner ∧ h.sender = d.peer) ↔
      incoming d h = true := by simp [incoming, and_assoc]
  have ho : (d.direction ≠ .incoming ∧ h.recipient = d.peer ∧ h.sender = d.owner) ↔
      outgoing d h = true := by simp [outgoing, and_assoc]
  cases r <;> simp only [Matches, ← and_assoc] <;>
    cases i : incoming d h <;> cases o : outgoing d h <;>
    simp [select, i, o, ← and_assoc] at * <;> try simp_all
  simp [hi.1.1, hi.1.2, hi.2]

/-- Abstract results of the actual providers. inspect includes canonical
framing, address binding and sender fingerprint computation. No function
in this structure is assumed correct by the control-flow theorem. -/
structure Providers where
  inspectRust : Option (Packet → Bool)
  inspectLegacy : Packet → Bool
  ec : String → Transcript → String → Bool
  pq : String → Transcript → String → Bool
  unwrap : String → WrapInput → String → Option String
  decrypt : String → String → AAD → String → Option String
  store : String → String → String → Bool
  utf8 : String → Option String

def inspected (v : Providers) (p : Packet) : Bool :=
  (v.inspectRust.getD v.inspectLegacy) p

def pinOK (v : Providers) (d : Device) (id : String) : Bool :=
  if d.owner = d.peer then true else
  match d.priorPin with
  | some old => old == id
  | none => v.store d.owner d.peer id

def openPacket (v : Providers) (d : Device) (p : Packet) : Option String :=
  let e := p.envelope
  let h := e.header
  if h.version != 4 || h.suiteName != suite || !inspected v p then none else
  (select d h).bind fun r =>
    if !v.ec h.sender (signed e) p.ecSignature then none else
    if !v.pq p.verificationKey (signed e) p.pqSignature then none else
    (v.unwrap d.localId (wrapInput h r) (slot h r).wrapped).bind fun k =>
      (v.decrypt k h.iv (aad h) e.ciphertext).bind fun bytes =>
        if pinOK v d (peerId h r) then v.utf8 bytes else none

/-- A result describes the exact arguments shared across all checks. -/
structure Evidence (v : Providers) (d : Device) (p : Packet) (text : String)
    (r : Role) (key bytes : String) : Prop where
  version : p.envelope.header.version = 4
  fixedSuite : p.envelope.header.suiteName = suite
  publicChecks : inspected v p = true
  route : Matches d p.envelope.header r
  classical : v.ec p.envelope.header.sender (signed p.envelope) p.ecSignature = true
  postQuantum : v.pq p.verificationKey (signed p.envelope) p.pqSignature = true
  unwrapped : v.unwrap d.localId (wrapInput p.envelope.header r)
    (slot p.envelope.header r).wrapped = some key
  authenticated : v.decrypt key p.envelope.header.iv (aad p.envelope.header)
    p.envelope.ciphertext = some bytes
  pinned : pinOK v d (peerId p.envelope.header r) = true
  decoded : v.utf8 bytes = some text

variable {v : Providers} {d : Device} {p : Packet} {text : String}

theorem release_iff :
    openPacket v d p = some text ↔ ∃ r key bytes, Evidence v d p text r key bytes := by
  unfold openPacket
  dsimp only
  constructor
  · intro success
    split at success
    · contradiction
    rename_i checked
    simp only [Bool.or_eq_true, bne_iff_ne, Bool.not_eq_true', not_or,
      Decidable.not_not, Bool.not_eq_false] at checked
    obtain ⟨r, route, success⟩ := Option.bind_eq_some.mp success
    split at success
    · contradiction
    rename_i ec
    split at success
    · contradiction
    rename_i pq
    obtain ⟨key, unwrap, success⟩ := Option.bind_eq_some.mp success
    obtain ⟨bytes, authenticated, success⟩ := Option.bind_eq_some.mp success
    split at success
    · rename_i pin
      exact ⟨r, key, bytes, checked.1.1, checked.1.2, checked.2,
        (select_iff _ _ _).mp route, by simpa using ec, by simpa using pq,
        unwrap, authenticated, pin, success⟩
    · contradiction
  · rintro ⟨r, key, bytes, h⟩
    simp [h.version, h.fixedSuite, h.publicChecks, (select_iff _ _ _).mpr h.route,
      h.classical, h.postQuantum, h.unwrapped, h.authenticated, h.pinned, h.decoded]

theorem rust_rejection_terminal {check : Packet → Bool}
    (active : v.inspectRust = some check) (reject : check p = false) :
    openPacket v d p = none := by
  simp [openPacket, inspected, active, reject]

theorem pinned_peer (success : openPacket v d p = some text)
    (distinct : d.owner ≠ d.peer) {old : String} (pin : d.priorPin = some old) :
    ∃ r, select d p.envelope.header = some r ∧ peerId p.envelope.header r = old := by
  obtain ⟨r, _, _, h⟩ := release_iff.mp success
  exact ⟨r, (select_iff _ _ _).mpr h.route, by
    have ok := h.pinned
    simp [pinOK, distinct, pin] at ok
    exact ok.symm⟩

/-- For the actual sender and bound verification key, assume one provider
accepts only transcripts the honest sender signed. No uniqueness of
signatures or computational claim about either algorithm is required. -/
def SoundFor (verify : Transcript → String → Bool) (sent : List Envelope) : Prop :=
  ∀ t sig, verify t sig = true → ∃ e ∈ sent, signed e = t

theorem authentic_envelope (sent : List Envelope)
    (success : openPacket v d p = some text)
    (sound : SoundFor (v.ec p.envelope.header.sender) sent ∨
      SoundFor (v.pq p.verificationKey) sent) :
    p.envelope ∈ sent := by
  obtain ⟨_, _, _, h⟩ := release_iff.mp success
  have issued : ∃ e ∈ sent, signed e = signed p.envelope := by
    rcases sound with ec | pq
    · exact ec _ _ h.classical
    · exact pq _ _ h.postQuantum
  obtain ⟨e, mem, same⟩ := issued
  exact signed_injective same ▸ mem

end Serotine.V4
