//! Dedicated Linux service supervisor. No identity is created by "serve".
#[cfg(target_os = "linux")]
mod service {
    use serde_json::json;
    use serotine_hosted::{Browser, Endpoint, Introspector, Resource, address, pipe::Pipe};
    use std::{env, process::Stdio, sync::Arc, time::Duration};
    use tokio::{
        net::TcpListener,
        process::Command,
        signal::unix::{SignalKind, signal},
        time::{sleep, timeout},
    };
    fn setting(key: &str) -> Option<String> {
        env::var(format!("SEROTINE_BOT_{key}"))
            .ok()
            .filter(|v| !v.is_empty())
    }

    pub async fn run() -> Option<()> {
        let mut args = env::args().skip(1);
        let provision = match args.next()?.as_str() {
            "serve" => false,
            "provision" if setting("ALLOW_PROVISION").as_deref() == Some("yes") => true,
            _ => return None,
        };
        if args.next().is_some() {
            return None;
        }
        let owner = setting("OWNER_ADDRESS")?;
        let bot = setting("ADDRESS").unwrap_or_default();
        if !address(&owner) || (!provision && (!address(&bot) || owner == bot)) {
            return None;
        }
        let service = if provision {
            None
        } else {
            let resource = Resource::new(
                setting("MCP_URL")?,
                setting("OAUTH_ISSUER")?,
                setting("OWNER_SUBJECT")?,
            )?;
            let auth = Introspector::configured()?;
            let port = setting("PORT")
                .unwrap_or_else(|| "3411".into())
                .parse::<u16>()
                .ok()?;
            if port < 1024 {
                return None;
            }
            let listener = TcpListener::bind(("127.0.0.1", port)).await.ok()?;
            Some((resource, auth, listener))
        };
        let mut term = signal(SignalKind::terminate()).ok()?;
        let mut interrupt = signal(SignalKind::interrupt()).ok()?;
        let mut cmd = Command::new("node");
        cmd.arg("hosted-bot/browser.cjs")
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        for key in [
            "HOME",
            "PATH",
            "LANG",
            "TMPDIR",
            "XDG_RUNTIME_DIR",
            "PLAYWRIGHT_BROWSERS_PATH",
        ] {
            if let Some(v) = env::var_os(key) {
                cmd.env(key, v);
            }
        }
        if provision {
            cmd.env("SEROTINE_BOT_ALLOW_PROVISION", "yes");
        }
        let mut child = cmd.spawn().ok()?;
        let pipe = Arc::new(Pipe::new(child.stdout.take()?, child.stdin.take()?));
        let result = pipe
            .request(
                json!({"op":"open","origin":setting("RELAY")?,"dir":setting("PROFILE")?,
            "owner":owner,"bot":bot,"provision":provision}),
            )
            .await?;
        let Some((resource, auth, listener)) = service else {
            let value = result["address"].as_str()?;
            if !address(value) || value == owner || !child.wait().await.ok()?.success() {
                return None;
            }
            println!("{}", json!({"address":value}));
            return Some(());
        };
        let endpoint = Endpoint::new(resource, auth, pipe.clone());
        println!("Managed endpoint listening on loopback.");
        let mut polling = tokio::spawn({
            let endpoint = endpoint.clone();
            async move { endpoint.poll().await }
        });
        let clean = tokio::select! {
            _=term.recv()=>true,
            _=interrupt.recv()=>true,
            _=endpoint.clone().serve(listener)=>false,
            _=&mut polling=>false,
            _=child.wait()=>false,
            _=async{loop{sleep(Duration::from_secs(2)).await;if !pipe.healthy().await{break}}}=>false
        };
        // Finish an in-flight command and release the profile lock on normal shutdown.
        let closed = timeout(Duration::from_secs(100), async {
            let result = endpoint.shutdown().await;
            polling.abort();
            result?;
            child.wait().await.ok()?.success().then_some(())
        })
        .await
        .ok()
        .flatten();
        if !clean {
            return None;
        }
        closed
    }
}
#[tokio::main]
async fn main() {
    #[cfg(target_os = "linux")]
    if service::run().await.is_some() {
        return;
    }
    eprintln!(
        "Managed endpoint failed to start or shut down. Review private service configuration."
    );
    std::process::exit(1)
}
