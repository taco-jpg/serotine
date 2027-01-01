CREATE TABLE IF NOT EXISTS V5Change (
  owner TEXT NOT NULL, revision INTEGER NOT NULL, head TEXT NOT NULL,
  device TEXT NOT NULL, op TEXT NOT NULL, entry TEXT NOT NULL,
  PRIMARY KEY(owner, revision), UNIQUE(owner, device, op)
);
CREATE TABLE IF NOT EXISTS V5Prekey (
  owner TEXT NOT NULL, device TEXT NOT NULL, id INTEGER NOT NULL,
  expires INTEGER NOT NULL, claimed INTEGER NOT NULL DEFAULT 0, entry TEXT NOT NULL,
  PRIMARY KEY(owner, device, id)
);
CREATE INDEX IF NOT EXISTS v5_prekey_expiry ON V5Prekey(expires);
CREATE TABLE IF NOT EXISTS V5Anchor (
  owner TEXT NOT NULL, device TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(owner, device)
);
CREATE TABLE IF NOT EXISTS V5Witness (
  owner TEXT NOT NULL, signer TEXT NOT NULL, head TEXT NOT NULL, observed INTEGER NOT NULL,
  proof TEXT NOT NULL, PRIMARY KEY(owner, signer)
);
