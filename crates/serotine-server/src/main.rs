use clap::Parser;
use serotine_core::Config;
use serotine_server::{Options, Runtime, app, maintain};
use std::{net::SocketAddr, path::PathBuf, sync::Arc, time::Duration};

#[derive(Parser)]
#[command(
    name = "serotine-server",
    version,
    about = "Rust server for the regular Serotine encrypted messenger"
)]
struct Arguments {
    #[arg(long, env = "SEROTINE_LISTEN", default_value = "127.0.0.1:3000")]
    listen: SocketAddr,
    #[arg(
        long,
        env = "SEROTINE_DATABASE",
        default_value = ".serotine/serotine.sqlite3"
    )]
    database: PathBuf,
    #[arg(long, env = "SEROTINE_OBJECTS", default_value = ".serotine/objects")]
    objects: PathBuf,
    #[arg(long, env = "SEROTINE_ASSETS", default_value = "dist/client")]
    assets: PathBuf,
    /// Exact externally visible origin. Set when serving behind an HTTPS proxy.
    #[arg(long, env = "SEROTINE_PUBLIC_ORIGIN")]
    public_origin: Option<String>,
}
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments = Arguments::parse();
    let listen = arguments.listen;
    let public_origin = arguments.public_origin.unwrap_or_else(|| {
        let host = if listen.ip().is_unspecified() {
            "localhost".to_owned()
        } else if listen.is_ipv6() {
            format!("[{}]", listen.ip())
        } else {
            listen.ip().to_string()
        };
        format!("http://{host}:{}", listen.port())
    });
    let stun_urls = std::env::var("CALL_STUN_URLS")
        .unwrap_or_else(|_| "stun:stun.cloudflare.com:3478".to_owned())
        .split(',')
        .map(str::trim)
        .map(str::to_owned)
        .collect();
    let options = Options {
        listen,
        database: arguments.database,
        objects: arguments.objects,
        assets: arguments.assets,
        public_origin,
        config: Config {
            v5_witness_keys: std::env::var("SEROTINE_V5_WITNESS_KEYS").ok(),
            v5_preview: std::env::var("SEROTINE_V5_PREVIEW").as_deref() == Ok("1"),
            v5_migration: std::env::var("SEROTINE_V5_MIGRATION").as_deref() == Ok("1"),
            v5_canary_hashes: std::env::var("SEROTINE_V5_CANARY_HASHES").ok(),
            giphy_api_key: std::env::var("NEXT_PUBLIC_GIPHY_API_KEY").ok(),
            stun_urls,
            ..Config::default()
        },
        turn_key_id: std::env::var("CALL_TURN_KEY_ID").ok(),
        turn_api_token: std::env::var("CALL_TURN_API_TOKEN").ok(),
    };
    let state = Arc::new(tokio::task::spawn_blocking(move || Runtime::open(options)).await??);
    let listener = tokio::net::TcpListener::bind(listen).await?;
    eprintln!(
        "Serotine Rust server listening on {} (public origin {})",
        listener.local_addr()?,
        state.origin
    );
    let maintenance_state = state.clone();
    let maintenance = tokio::spawn(async move {
        let mut timer = tokio::time::interval(Duration::from_secs(300));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            if maintain(maintenance_state.clone()).await.is_err() {
                eprintln!(
                    "Serotine maintenance could not finish; it will retry on the next interval."
                );
            }
        }
    });
    axum::serve(listener, app(state))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    maintenance.abort();
    Ok(())
}
