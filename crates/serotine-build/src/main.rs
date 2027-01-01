//! Locked WebAssembly builds and packaging for all Serotine renderers.
//! Never deploys or contacts a relay. Node is the esbuild/PostCSS host.
mod config;
mod native;
mod portable;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const TARGET: &str = "wasm32-unknown-unknown";
const CLIENT: &str = "client-core/Cargo.toml";
const WEB: &str = "client-core/pkg/web";

fn run(cmd: &mut Command) -> Result<()> {
    if !cmd.status()?.success() {
        return Err(format!("{} failed", cmd.get_program().to_string_lossy()).into());
    }
    Ok(())
}
fn output(cmd: &mut Command) -> Result<Value> {
    let out = cmd.stderr(Stdio::inherit()).output()?;
    if !out.status.success() {
        return Err(format!("{} failed", cmd.get_program().to_string_lossy()).into());
    }
    Ok(serde_json::from_slice(&out.stdout)?)
}
fn cargo() -> Command {
    Command::new(env::var_os("CARGO").unwrap_or_else(|| "cargo".into()))
}
fn node() -> Command {
    Command::new(env::var_os("SEROTINE_NODE").unwrap_or_else(|| "node".into()))
}

fn preview() -> bool {
    config::migration() || env::var("SEROTINE_V5_PREVIEW").as_deref() == Ok("1")
}

fn wasm(manifest: &str, package: &str, module: &str, dest: &Path, node_target: bool) -> Result<()> {
    let common = ["--manifest-path", manifest, "--locked"];
    let mut build = cargo();
    build
        .arg("build")
        .args(common)
        .args(["--release", "--target", TARGET, "-p", package]);
    if manifest == CLIENT && preview() {
        build.args(["--features", "v5-preview"]);
    }
    if package == "serotine-worker" {
        build.env("SEROTINE_COMPILED_MIGRATION_PINS", config::worker_pins()?);
    }
    run(&mut build)?;
    let meta =
        output(
            cargo()
                .arg("metadata")
                .args(common)
                .args(["--no-deps", "--format-version", "1"]),
        )?;
    let target = Path::new(
        meta["target_directory"]
            .as_str()
            .ok_or("missing Cargo target")?,
    );
    let input = target
        .join(TARGET)
        .join("release")
        .join(format!("{}.wasm", package.replace('-', "_")));
    fs::create_dir_all(dest)?;
    let mut bindgen = Command::new("wasm-bindgen");
    bindgen
        .arg(input)
        .args([
            "--target",
            if node_target { "nodejs" } else { "web" },
            "--out-name",
            module,
            "--out-dir",
        ])
        .arg(dest);
    if manifest != CLIENT {
        bindgen.arg("--no-typescript");
    }
    run(&mut bindgen)?;
    let binary = fs::read(dest.join(format!("{module}_bg.wasm")))?;
    if !binary.starts_with(b"\0asm\x01\0\0\0") {
        return Err("invalid wasm-bindgen output".into());
    }
    eprintln!("{package} built ({} Wasm bytes)", binary.len());
    Ok(())
}

fn client() -> Result<()> {
    let out = Path::new(WEB);
    wasm(CLIENT, "serotine-client-compat", "client", out, false)?;
    // This file is injected into the hashed bundle so the bindings and the
    // embedded module cannot get out of sync across a cached application update.
    fs::write(
        out.join("engine.mjs"),
        r#"import * as core from "./client.js"
import bytes from "./client_bg.wasm"
function initialize() {
  if (typeof WebAssembly === "undefined") return undefined
  try { core.initSync({module: bytes}) } catch (error) {
    if (error instanceof WebAssembly.CompileError) return undefined
    throw error
  }
  return core
}
export const __SEROTINE_CLIENT__ = initialize()
"#,
    )?;
    Ok(())
}

fn worker() -> Result<()> {
    let out = Path::new("dist/worker");
    wasm(
        "Cargo.toml",
        "serotine-worker",
        "serotine_worker",
        out,
        false,
    )?;
    fs::write(
        out.join("index.js"),
        r#"import {initSync,fetch,scheduled,RelayRealtimeStore,CallSignalingHub} from './serotine_worker.js';
import wasmModule from './serotine_worker_bg.wasm';
initSync({module:wasmModule});
export {RelayRealtimeStore,CallSignalingHub};
export default {fetch,scheduled};
"#,
    )?;
    fs::write(out.join("package.json"), "{\"type\":\"module\"}\n")?;
    if env::var("WORKERS_CI").as_deref() == Ok("1") {
        fs::create_dir_all(".wrangler/deploy")?;
        fs::write(
            ".wrangler/deploy/config.json",
            "{\"configPath\":\"../../wrangler.rust.toml\"}\n",
        )?;
    }
    Ok(())
}
fn route() -> Result<()> {
    let source = env::current_dir()?;
    fs::create_dir_all(WEB)?;
    let dest = Path::new(WEB).join("route.wasm");
    run(
        Command::new(env::var_os("RUSTC").unwrap_or_else(|| "rustc".into()))
            .args([
                "--edition=2024",
                "--target=wasm32-unknown-unknown",
                "--crate-type=cdylib",
                "-Copt-level=s",
                "-Clto=fat",
                "-Cpanic=abort",
                "-Cstrip=symbols",
                "--remap-path-prefix",
            ])
            .arg(format!("{}=serotine", source.display()))
            .arg("-o")
            .arg(&dest)
            .arg("browser/rust-ui/route.rs"),
    )?;
    if fs::metadata(dest)?.len() > 32 * 1024 {
        return Err("route module exceeds 32 KiB".into());
    }
    Ok(())
}

fn public_assets(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            public_assets(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), target)?;
        } else {
            return Err(io::Error::other("public assets must be regular files"));
        }
    }
    Ok(())
}

fn forbidden(path: &str) -> bool {
    let path = path.replace('\\', "/");
    let path = path.trim_start_matches("./");
    ["app/api", "app/actions", "lib/db"].iter().any(|name| {
        path.strip_prefix(name)
            .is_some_and(|tail| tail.is_empty() || tail.starts_with(['/', '.']))
    }) || path
        .split('/')
        .collect::<Vec<_>>()
        .windows(2)
        .any(|w| w[0] == "node_modules" && matches!(w[1], "server-only" | "@opennextjs"))
}
fn web_path(root: &Path, name: &str) -> Result<String> {
    let name = name.replace('\\', "/");
    let rel = name
        .strip_prefix(&format!("{}/", root.display()))
        .ok_or("unexpected output root")?;
    if !rel.starts_with("assets/")
        || rel.split('/').any(|p| {
            p.is_empty()
                || p == "."
                || p == ".."
                || !p
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
    {
        return Err("invalid asset path".into());
    }
    Ok(format!("/{rel}"))
}
fn package(metadata: &Value, root: &Path, with_download: bool) -> Result<()> {
    let inputs = metadata["inputs"]
        .as_array()
        .ok_or("missing bundler inputs")?;
    for path in inputs {
        let name = path.as_str().ok_or("bad bundler input")?;
        if forbidden(name) {
            return Err(format!("server code in client bundle: {name}").into());
        }
    }
    let files = metadata["outputs"]
        .as_object()
        .ok_or("missing bundle outputs")?;
    let (js, entry) = files
        .iter()
        .find(|(_, v)| v["entryPoint"] == "browser/main.tsx")
        .ok_or("missing browser entry")?;
    let css = entry["cssBundle"]
        .as_str()
        .ok_or("missing browser stylesheet")?;
    if !files.contains_key(css) {
        return Err("stylesheet absent from build outputs".into());
    }
    let js = web_path(root, js)?;
    let css = web_path(root, css)?;
    public_assets(Path::new("public"), root)?;
    let mut artifacts = Map::new();
    for name in files.keys() {
        let web = web_path(root, name)?;
        let bytes = fs::read(root.join(&web[1..]))?;
        artifacts.insert(
            web,
            json!({"bytes":bytes.len(),"sha256":hex::encode(Sha256::digest(&bytes))}),
        );
    }
    if with_download {
        let data = fs::read("dist/Serotine.html")?;
        let name = "downloads/Serotine.html";
        fs::create_dir_all(root.join("downloads"))?;
        fs::write(root.join(name), &data)?;
        artifacts.insert(
            format!("/{name}"),
            json!({"bytes":data.len(),"sha256":hex::encode(Sha256::digest(&data))}),
        );
    }
    let recovery = match files
        .iter()
        .find(|(_, v)| v["entryPoint"] == "browser/v5-recovery.ts")
    {
        Some((path, _)) if preview() => format!(
            r#"<meta name="serotine-v5-recovery" content="{}">"#,
            web_path(root, path)?
        ),
        None if !preview() => String::new(),
        _ => return Err("v5 backup worker does not match preview setting".into()),
    };
    let peer = root != Path::new("dist/client");
    let html = include_str!("../../../browser/index.html")
        .replace("{{RECOVERY}}", &recovery)
        .replace("{{POLICY}}", if peer {r#"<meta name="referrer" content="no-referrer">
  <meta http-equiv="Content-Security-Policy" content="connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">"#} else {""})
        .replace("{{DESCRIPTION}}",if peer {"Direct one-to-one messaging without a relay."}else{"Private, end-to-end encrypted chats, groups, and file sharing."})
        .replace("{{APP_JS}}", &js)
        .replace("{{APP_CSS}}", &css)
        .replace(
            "{{FIRST_PAINT}}",
            metadata["firstPaint"]
                .as_str()
                .ok_or("missing first paint script")?,
        );
    let manifest = json!({"version":1,"javascript":js,"css":css,"artifacts":artifacts});
    fs::write(
        root.join("asset-manifest.json"),
        serde_json::to_string_pretty(&manifest)? + "\n",
    )?;
    if root == Path::new("dist/portable") {
        portable::assemble(root, html, &js, &css)?
    } else {
        fs::write(root.join("index.html"), html)?
    }
    eprintln!("Packaged {} browser assets", artifacts.len());
    Ok(())
}
fn web(mode: &str) -> Result<()> {
    if mode == "web-download" && preview() {
        return web("web");
    }
    if mode != "web" && preview() {
        return Err("The v5 preview needs an online directory. Build the peer client with SEROTINE_V5_PREVIEW unset.".into());
    }
    client()?;
    if env::var("SEROTINE_RUST_UI").as_deref() != Ok("0") {
        route()?;
    }
    // Both packages use the exact same freshly compiled client. A stale
    // standalone file must never be advertised after a failed peer build.
    if mode == "web-download" {
        render("portable")?;
    }
    render(mode)
}

fn render(mode: &str) -> Result<()> {
    let (root, flag) = match mode {
        "portable" => (Path::new("dist/portable"), "--portable"),
        "peer" => (Path::new("dist/peer"), "--peer-only"),
        "web-download" => (Path::new("dist/client"), "--with-peer-download"),
        _ => (Path::new("dist/client"), "--web"),
    };
    if root.exists() {
        fs::remove_dir_all(root)?;
    }
    fs::create_dir_all(root)?;
    let result = output(config::bundler()?.args(["scripts/build-client.mjs", "--bundle", flag]))
        .and_then(|m| package(&m, root, mode == "web-download"))
        .and_then(|_| {
            if root == Path::new("dist/client") {
                config::record_browser()
            } else {
                Ok(())
            }
        });
    if result.is_err() {
        fs::remove_dir_all(root)?;
    }
    result
}
fn main() -> Result<()> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    env::set_current_dir(root)?;
    match env::args().nth(1).as_deref() {
        Some(mode @ ("web" | "web-download" | "peer" | "portable")) => web(mode),
        Some("mode") => config::mode(),
        Some("client") => client(),
        Some("native") => native::build(true),
        Some("native-release") => native::build(false),
        Some("worker") => worker(),
        Some("route") => route(),
        Some("test-client") => {
            wasm(
                CLIENT,
                "serotine-client-compat",
                "serotine_client_compat",
                Path::new("client-core/pkg"),
                true,
            )?;
            run(node().args([
                "--test",
                "client-core/tests/wasm-interop.test.mjs",
                "client-core/tests/file-interop.test.mjs",
            ]))?;
            if preview() {
                run(node().args([
                    "--require",
                    "./client-core/tests/activate.cjs",
                    "--test",
                    "client-core/tests/v5-packets.test.mjs",
                    "tests/v5-preview.test.cjs",
                ]))?;
            }
            run(node()
                .args([
                    "--require",
                    "./client-core/tests/activate.cjs",
                    "--test",
                    "--test-concurrency=2",
                ])
                .args(
                    include_str!("../../../client-core/tests/integration.txt")
                        .lines()
                        .filter(|s| !s.is_empty()),
                ))
        }
        _ => Err("expected mode, web, web-download, peer, portable, native, native-release, client, worker, route or test-client".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn static_boundary() {
        for name in [
            "app/api/relay/route.ts",
            "./app/actions.ts",
            "lib/db.ts",
            "node_modules/@opennextjs/cloudflare/a",
            "a\\node_modules\\server-only\\index.js",
        ] {
            assert!(forbidden(name));
        }
        for name in [
            "app/page.tsx",
            "lib/db-renderer.ts",
            "app/actions-button.tsx",
        ] {
            assert!(!forbidden(name));
        }
    }
    #[test]
    fn output_names() {
        assert_eq!(
            web_path(Path::new("dist/client"), "dist/client/assets/a-1.js").unwrap(),
            "/assets/a-1.js"
        );
        for name in [
            "dist/client/../a",
            "dist/client/assets/../a",
            "dist/client/assets/\"bad",
            "dist/worker/index.js",
        ] {
            assert!(web_path(Path::new("dist/client"), name).is_err());
        }
    }
}
