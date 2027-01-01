//! Newline-delimited private stdio. No shell, listening debug port or shared file.
//! On interrupted I/O the stream remains unusable. A late response cannot be
//! mistaken for the next operation or cause a message to be sent twice.
use super::Browser;
use async_trait::async_trait;
use serde_json::Value;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    sync::Mutex,
    time::{Duration, timeout},
};

struct Channel<R, W> {
    input: BufReader<R>,
    output: W,
    ready: bool,
}
pub struct Pipe<R, W>(Mutex<Channel<R, W>>);
impl<R: AsyncRead, W> Pipe<R, W> {
    pub fn new(input: R, output: W) -> Self {
        Self(Mutex::new(Channel {
            input: BufReader::new(input),
            output,
            ready: true,
        }))
    }
    pub async fn healthy(&self) -> bool {
        self.0.lock().await.ready
    }
}
impl<R: AsyncRead + Unpin, W: AsyncWrite + Unpin> Channel<R, W> {
    async fn exchange(&mut self, mut command: Vec<u8>) -> Option<Value> {
        command.push(b'\n');
        self.output.write_all(&command).await.ok()?;
        self.output.flush().await.ok()?;
        let mut line = vec![];
        (&mut self.input)
            .take(8 * 1024 * 1024)
            .read_until(b'\n', &mut line)
            .await
            .ok()?;
        if line.last() != Some(&b'\n') {
            return None;
        }
        let mut response: Value = serde_json::from_slice(&line).ok()?;
        let accepted = response.get("ok")?.as_bool()?;
        self.ready = true;
        accepted.then(|| response["value"].take())
    }
}
#[async_trait]
impl<R: AsyncRead + Unpin + Send, W: AsyncWrite + Unpin + Send> Browser for Pipe<R, W> {
    async fn request(&self, command: Value) -> Option<Value> {
        let mut channel = self.0.lock().await;
        if !channel.ready {
            return None;
        }
        channel.ready = false;
        timeout(
            Duration::from_secs(90),
            channel.exchange(serde_json::to_vec(&command).ok()?),
        )
        .await
        .ok()?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;
    use tokio::io::{duplex, split};
    #[tokio::test]
    async fn interrupted_exchange_cannot_reuse_a_reply() {
        let (a, b) = duplex(512);
        let (r, w) = split(a);
        let p = Arc::new(Pipe::new(r, w));
        let (first, mut reply) = split(b);
        let task = tokio::spawn({
            let p = p.clone();
            async move { p.request(json!({"op":"tick"})).await }
        });
        let mut line = String::new();
        BufReader::new(first).read_line(&mut line).await.unwrap();
        assert_eq!(line, "{\"op\":\"tick\"}\n");
        task.abort();
        let _ = task.await;
        reply
            .write_all(b"{\"ok\":true,\"value\":\"old\"}\n")
            .await
            .unwrap();
        assert!(!p.healthy().await);
        assert!(p.request(json!({"op":"call"})).await.is_none());
    }
    #[tokio::test]
    async fn application_error_does_not_desynchronize_stream() {
        let source = &b"{\"ok\":false}\n{\"ok\":true,\"value\":{\"pending\":true}}\n"[..];
        let p = Pipe::new(source, Vec::new());
        assert!(p.request(json!({})).await.is_none());
        assert_eq!(p.request(json!({})).await, Some(json!({"pending":true})));
    }
}
