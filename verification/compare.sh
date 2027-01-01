#!/usr/bin/env bash
# Compare the executable models with unmodified runtime functions on synthetic data.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
export LEAN_VECTORS="$work/vectors"
(
  cd verification
  lake build
  if ! lake env lean -DwarningAsError=true --run tests/Vectors.lean > "$LEAN_VECTORS"; then
    cat "$LEAN_VECTORS" >&2
    exit 1
  fi
)

# Expose private test APIs only in temporary copies of the two crates.
# Reuse dependencies from the current build where possible.
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target/lean-comparison}"
cp Cargo.toml Cargo.lock "$work/"
cp -R crates migrations "$work/"
core="$work/crates/serotine-core/src"
mkdir -p "$core/auth"
cp verification/tests/relay.rs "$core/auth/lean_trace.rs"
printf '\n#[cfg(test)]\nmod lean_trace;\n' >> "$core/auth.rs"
cargo test --locked --manifest-path "$work/Cargo.toml" -p serotine-core --lib lean_relay_trace -- --nocapture

native=experiments/protocol-v5/rust
mkdir -p "$work/native"
cp "$native/Cargo.toml" "$native/Cargo.lock" "$work/native/"
cp -R "$native/src" "$work/native/"
cp verification/tests/session.rs "$work/native/src/session/lean_trace.rs"
printf '\n#[cfg(test)]\nmod lean_trace;\n' >> "$work/native/src/session.rs"
cargo test --locked --manifest-path "$work/native/Cargo.toml" --lib lean_session_trace -- --nocapture

cargo build --locked --manifest-path client-core/Cargo.toml --target wasm32-unknown-unknown
export SEROTINE_WASM_DIR="$work/wasm"
wasm-bindgen --target nodejs --out-dir "$SEROTINE_WASM_DIR" \
  "$CARGO_TARGET_DIR/wasm32-unknown-unknown/debug/serotine_client_compat.wasm"
node verification/tests/browser.mjs
