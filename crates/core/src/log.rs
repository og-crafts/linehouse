//! Session logs: the text a terminal showed, without colour codes. Only output is written, never what is typed.
use crate::{term::{Event, Sink}, Result};
use std::{io::Write, path::Path, sync::{Arc, Mutex}};

#[derive(Default)]
pub struct Plain { st: u8 }
impl Plain {
    pub fn feed(&mut self, d: &[u8]) -> Vec<u8> {
        let mut o = Vec::with_capacity(d.len());
        for &b in d {
            self.st = match (self.st, b) {
                (0, 0x1b) => 1,
                (0, b'\n' | b'\t') => { o.push(b); 0 }
                (0, 0x00..=0x1f | 0x7f) => 0,
                (0, _) => { o.push(b); 0 }
                (1, b'[') => 2,
                (1, b']' | b'P' | b'X' | b'^' | b'_') => 3,
                (1, b' '..=b'/') => 5,
                (1, _) => 0,
                (2, 0x40..=0x7e) => 0,
                (2, _) => 2,
                (3, 0x07) => 0,
                (3, 0x1b) => 4,
                (3, _) => 3,
                (4, b'\\') => 0,
                (4, _) => 3,
                (_, _) => 0,
            };
        }
        o
    }
}
/// A sink that also appends to a new private file. A full disk stops the log, never the terminal.
pub fn tee(sink: Sink, path: &Path) -> Result<Sink> {
    if let Some(d) = path.parent() { std::fs::create_dir_all(d)?; }
    let mut o = std::fs::OpenOptions::new(); o.append(true).create(true);
    #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; o.mode(0o600); }
    let st = Mutex::new((Plain::default(), Some(std::io::BufWriter::new(o.open(path)?))));
    Ok(Arc::new(move |e| {
        if let Ok(mut g) = st.lock() {
            let (p, f) = &mut *g;
            if let Some(w) = f {
                let r = match &e { Event::Data(b) => w.write_all(&p.feed(b)), Event::Reset(_) => w.write_all(b"\n[screen redrawn]\n"), Event::Exit(x) => w.write_all(format!("\n[{x}]\n").as_bytes()) }.and_then(|_| w.flush());
                if r.is_err() { *f = None; }
            }
        }
        sink(e)
    }))
}
/// A file name for a log: no path parts from the session name.
pub fn name(title: &str, stamp: u64) -> String {
    let t: String = title.chars().map(|c| if c.is_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '-' }).take(60).collect();
    format!("{}-{stamp}.log", t.trim_start_matches('.'))
}
/// How often a text appears in a log, whatever its case. Reads in pieces, so a large log costs no memory.
pub fn count(path: &Path, q: &str) -> Result<usize> {
    use std::io::{BufRead, Read};
    let q = q.to_lowercase(); if q.is_empty() { return Ok(0); }
    let mut r = std::io::BufReader::new(std::fs::File::open(path)?); let (mut n, mut b) = (0, vec![]);
    loop { b.clear(); if r.by_ref().take(1 << 20).read_until(b'\n', &mut b)? == 0 { return Ok(n) } n += String::from_utf8_lossy(&b).to_lowercase().matches(&q).count(); }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plain_text_only() {
        let mut p = Plain::default();
        assert_eq!(p.feed(b"\x1b[1;32mok\x1b[0m\r\n\x1b]0;ti"), b"ok\n");
        assert_eq!(p.feed(b"tle\x07caf\xc3\xa9\x1b(B!\x1bP1;2q\x1b\\z"), b"caf\xc3\xa9!z");
        assert_eq!(name("../../etc/x y", 5), "-..-etc-x-y-5.log");
    }
    #[test]
    fn writes_and_passes_on() {
        let d = tempfile::tempdir().unwrap(); let f = d.path().join("a/b.log");
        let n = Arc::new(Mutex::new(0)); let m = n.clone();
        let s = tee(Arc::new(move |_| *m.lock().unwrap() += 1), &f).unwrap();
        s(Event::Data(bytes::Bytes::from_static(b"hi\x1b[K\r\n"))); s(Event::Exit("done".into()));
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "hi\n\n[done]\n"); assert_eq!(*n.lock().unwrap(), 2); assert_eq!((count(&f, "DONE").unwrap(), count(&f, "x").unwrap(), count(&f, "").unwrap()), (1, 0, 0));
    }
}
