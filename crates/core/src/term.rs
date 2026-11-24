//! A running terminal, whatever is behind it. Output is credit based: the reader stops when the UI falls behind, so
//! no byte is dropped and the source slows down.
use bytes::Bytes;
use std::sync::{atomic::{AtomicBool, Ordering}, Arc};
use tokio::sync::{mpsc, Semaphore};

pub const WINDOW: usize = 1 << 20;
#[derive(Debug, Clone)]
pub enum Event { Data(Bytes), Reset(Bytes), Exit(String) }
#[derive(Debug)]
pub enum Cmd { Write(Bytes), Resize(u16, u16), Close }
pub type Sink = Arc<dyn Fn(Event) + Send + Sync>;

#[derive(Clone)]
pub struct Term { pub cmd: mpsc::Sender<Cmd>, credit: Arc<Semaphore>, closed: Arc<AtomicBool> }
pub struct Out { sink: Sink, credit: Arc<Semaphore>, closed: Arc<AtomicBool> }
pub fn pair(sink: Sink) -> (Term, Out, mpsc::Receiver<Cmd>) {
    let (tx, rx) = mpsc::channel(256);
    let credit = Arc::new(Semaphore::new(WINDOW));
    let closed = Arc::new(AtomicBool::new(false));
    (Term { cmd: tx, credit: credit.clone(), closed: closed.clone() }, Out { sink, credit, closed }, rx)
}
impl Term {
    /// The UI has drawn this many bytes.
    pub fn ack(&self, n: usize) {
        let room = WINDOW.saturating_sub(self.credit.available_permits());
        self.credit.add_permits(n.min(room));
    }
    pub async fn write(&self, b: impl Into<Bytes>) -> bool { self.cmd.send(Cmd::Write(b.into())).await.is_ok() }
    pub async fn resize(&self, c: u16, r: u16) { let _ = self.cmd.send(Cmd::Resize(c.max(1), r.max(1))).await; }
    pub async fn close(&self) { self.closed.store(true, Ordering::SeqCst); self.credit.add_permits(WINDOW); let _ = self.cmd.send(Cmd::Close).await; }
}
impl Out {
    pub async fn data(&self, b: Bytes) {
        let mut b = b;
        while !b.is_empty() && !self.closed.load(Ordering::SeqCst) {
            let part = b.split_to(b.len().min(32 * 1024));
            match self.credit.acquire_many(part.len() as u32).await { Ok(p) => p.forget(), Err(_) => return }
            (self.sink)(Event::Data(part));
        }
    }
    /// Data that must not wait (used where one slow pane may not block the others).
    pub fn try_data(&self, b: &Bytes) -> bool {
        match self.credit.try_acquire_many(b.len() as u32) { Ok(p) => { p.forget(); (self.sink)(Event::Data(b.clone())); true } Err(_) => false }
    }
    /// Replaces the whole screen. Never charged: the UI does not acknowledge it.
    pub fn reset(&self, b: Bytes) { (self.sink)(Event::Reset(b)); }
    /// True once the UI has caught up enough to resync.
    pub fn room(&self) -> bool { self.credit.available_permits() > WINDOW / 2 }
    pub fn exit(&self, why: impl Into<String>) { (self.sink)(Event::Exit(why.into())); }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    #[tokio::test]
    async fn a_slow_ui_stops_the_source_and_loses_nothing() {
        let got = Arc::new(AtomicUsize::new(0)); let g = got.clone();
        let (t, o, _rx) = pair(Arc::new(move |e| if let Event::Data(b) = e { g.fetch_add(b.len(), Ordering::SeqCst); }));
        let total = WINDOW * 3;
        let h = tokio::spawn(async move { o.data(Bytes::from(vec![b'x'; total])).await });
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let first = got.load(Ordering::SeqCst);
        assert!(first <= WINDOW && first > 0);
        assert!(!h.is_finished());
        while !h.is_finished() { t.ack(64 * 1024); tokio::time::sleep(std::time::Duration::from_millis(1)).await; }
        assert_eq!(got.load(Ordering::SeqCst), total);
    }
    #[tokio::test]
    async fn close_frees_a_blocked_source() {
        let (t, o, _rx) = pair(Arc::new(|_| {}));
        let h = tokio::spawn(async move { o.data(Bytes::from(vec![0; WINDOW * 2])).await });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        t.close().await;
        tokio::time::timeout(std::time::Duration::from_secs(1), h).await.unwrap().unwrap();
    }
}
