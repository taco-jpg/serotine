-- Immutable public address bindings. Preserve these alongside retirement records.
CREATE TABLE IF NOT EXISTS PeerEncryptionKey (
  address TEXT PRIMARY KEY,
  kem TEXT NOT NULL,
  verification TEXT NOT NULL,
  binding TEXT NOT NULL
);
