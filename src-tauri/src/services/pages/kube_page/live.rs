//! One bounded tail per open log stream. Discard old records at the producer
//! even when the webview is too busy to acknowledge the preceding batch.
use std::{collections::VecDeque, sync::Arc, time::Duration};

use futures_util::io::{AsyncRead, AsyncReadExt};
use serde::Serialize;
use tokio::sync::mpsc;

use super::{chosen_log, place, pod_object, Clusters, KubeError, KubePageError, KubePin, LOG_TAIL};

pub const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_LINES: usize = 2000;
const FRAME: Duration = Duration::from_millis(250);

pub fn open(pin: Option<&KubePin>, clusters: &Arc<Clusters>, pod: &str, container: &str) -> Result<impl AsyncRead + Unpin + Send + use<>, KubePageError> {
    let target = place(pin, clusters)?;
    let ns = &target.place.namespace;
    let object = pod_object(&target.api, ns, pod)?;
    let (container, _) = chosen_log(&object, Some(container), Some(false))?;
    Ok(target.api.live_logs(ns, pod, &container, LOG_TAIL)?)
}

#[derive(Default, Serialize)]
pub struct Batch {
    lines: VecDeque<String>,
    bytes: usize,
    count: usize,
}

#[derive(Default)]
struct Tail {
    batch: Batch,
    partial: Vec<u8>,
    truncated: bool,
}

impl Tail {
    fn push(&mut self, data: &[u8]) {
        for chunk in data.split_inclusive(|b| *b == b'\n') {
            let room = MAX_BYTES - self.partial.len();
            self.partial.extend_from_slice(&chunk[..room.min(chunk.len())]);
            self.truncated |= chunk.len() > room;
            if chunk.ends_with(b"\n") {
                self.finish_line();
            }
        }
    }

    fn finish_line(&mut self) {
        let bytes = self.partial.strip_suffix(b"\n").unwrap_or(&self.partial);
        let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
        let mut line = String::from_utf8_lossy(bytes).into_owned();
        if self.truncated || line.len() >= MAX_BYTES {
            let mut end = (MAX_BYTES - 4).min(line.len());
            while !line.is_char_boundary(end) {
                end -= 1;
            }
            line.truncate(end);
            line.push('…');
        }
        self.partial.clear();
        self.truncated = false;
        let batch = &mut self.batch;
        batch.bytes += line.len() + 1;
        batch.count += 1;
        batch.lines.push_back(line);
        while batch.lines.len() > MAX_LINES || batch.bytes > MAX_BYTES {
            if let Some(old) = batch.lines.pop_front() {
                batch.bytes -= old.len() + 1;
            }
        }
    }
}

pub async fn pump(mut input: impl AsyncRead + Unpin, mut ack: mpsc::Receiver<()>, send: impl Fn(Batch) -> bool) -> Result<(), KubePageError> {
    let mut tail = Tail::default();
    let mut buf = vec![0; 32 * 1024];
    let mut ready = true;
    let mut eof = false;
    let mut result = Ok(());
    let mut next = tokio::time::Instant::now() + FRAME;
    loop {
        if eof && ready && tail.batch.count == 0 {
            return result;
        }
        tokio::select! {
            biased;
            signal = ack.recv() => {
                if signal.is_none() { return Ok(()); }
                ready = true;
            }
            _ = tokio::time::sleep_until(next), if ready && tail.batch.count != 0 => {
                if !send(std::mem::take(&mut tail.batch)) { return Ok(()); }
                ready = false;
                next = tokio::time::Instant::now() + FRAME;
            }
            read = input.read(&mut buf), if !eof => {
                let n = read.unwrap_or_else(|e| {
                    result = Err(KubeError::Cluster(e.to_string()).into());
                    0
                });
                if n == 0 {
                    eof = true;
                    if !tail.partial.is_empty() { tail.finish_line(); }
                } else {
                    tail.push(&buf[..n]);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn final_partial_line_is_flushed_and_acknowledged() {
        let (tx, rx) = mpsc::channel(1);
        let received = std::cell::Cell::new(false);
        pump(&b"first\nlast"[..], rx, |batch| {
            assert_eq!(batch.lines, ["first", "last"]);
            assert_eq!(batch.count, 2);
            received.set(true);
            tx.try_send(()).is_ok()
        })
        .await
        .unwrap();
        assert!(received.get());
    }

    #[tokio::test]
    async fn closing_the_tab_interrupts_a_silent_stream() {
        let (tx, rx) = mpsc::channel(1);
        let input = futures_util::stream::pending::<std::io::Result<Vec<u8>>>();
        let input = futures_util::TryStreamExt::into_async_read(input);
        drop(tx);
        tokio::time::timeout(Duration::from_secs(1), pump(input, rx, |_| panic!("unexpected batch")))
            .await
            .unwrap()
            .unwrap();
    }

    #[test]
    fn splits_only_on_newlines_and_bounds_bursts() {
        let mut tail = Tail::default();
        for byte in "привет\r\n\n".as_bytes() {
            tail.push(&[*byte]);
        }
        assert_eq!(tail.batch.lines, ["привет", ""]);
        for i in 0..3000 {
            tail.push(format!("{i}\n").as_bytes());
        }
        assert_eq!(tail.batch.count, 3002);
        assert_eq!(tail.batch.lines.len(), MAX_LINES);
        assert_eq!(tail.batch.lines[0], "1000");
        tail.push("я".repeat(MAX_BYTES).as_bytes());
        assert_eq!(tail.partial.len(), MAX_BYTES);
        tail.push(b"\n");
        assert!(tail.batch.bytes <= MAX_BYTES);
        assert_eq!(tail.batch.lines.len(), 1);
        assert!(tail.batch.lines[0].ends_with('…'));
    }
}
