//! Test-only adapter. This example owns no profile, login or external connection.
//! The test process supplies synthetic auth answers and a disposable page via stdio.
use async_trait::async_trait;
use serde_json::json;
use serotine_hosted::{Browser, Endpoint, Resource, Role, Verifier, pipe::Pipe};
use std::sync::Arc;
use tokio::{
    io::{Stdin, Stdout, stdin, stdout},
    net::TcpListener,
};

struct Synthetic(Arc<Pipe<Stdin, Stdout>>);
#[async_trait]
impl Verifier for Synthetic {
    async fn verify(&self, token: &str, _: &Resource) -> Option<Role> {
        match self
            .0
            .request(json!({"op":"verify","token":token}))
            .await?
            .as_str()?
        {
            "agent" => Some(Role::Agent),
            "owner" => Some(Role::Owner),
            _ => None,
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let r = Resource::new(
        "https://bot.example.invalid/mcp".into(),
        "https://auth.example.invalid".into(),
        "synthetic".into(),
    )
    .unwrap();
    let pipe = Arc::new(Pipe::new(stdin(), stdout()));
    pipe.request(json!({"op":"listening","port":listener.local_addr().unwrap().port()}))
        .await
        .unwrap();
    let endpoint = Endpoint::new(r, Synthetic(pipe.clone()), pipe);
    endpoint.serve(listener).await.unwrap()
}
