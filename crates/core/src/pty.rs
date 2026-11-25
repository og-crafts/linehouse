//! Local shells.
use crate::{err, term::{pair, Cmd, Sink, Term}, Error, Result};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};

/// Shells worth offering on this machine.
pub fn shells() -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = vec![];
    #[cfg(windows)]
    {
        for (n, c) in [("PowerShell 7", "pwsh.exe"), ("PowerShell", "powershell.exe"), ("Command Prompt", "cmd.exe"), ("WSL", "wsl.exe")] {
            let found = std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(c).is_file()));
            if found { v.push((n.into(), c.into())); }
        }
        let git = r"C:\Program Files\Git\bin\bash.exe";
        if std::path::Path::new(git).is_file() { v.push(("Git Bash".into(), git.into())); }
    }
    #[cfg(unix)]
    {
        if let Ok(s) = std::env::var("SHELL") { v.push(("Default shell".into(), s)); }
        if let Ok(t) = std::fs::read_to_string("/etc/shells") {
            for l in t.lines().map(str::trim).filter(|l| l.starts_with('/')) {
                if std::path::Path::new(l).is_file() && !v.iter().any(|(n, c)| c == l || n == l.rsplit('/').next().unwrap_or(l)) { v.push((l.rsplit('/').next().unwrap_or(l).into(), l.into())); }
            }
        }
    }
    v
}
pub fn open(shell: &str, cwd: Option<&str>, cols: u16, rows: u16, sink: Sink) -> Result<Term> {
    let list = shells();
    let prog = if shell.is_empty() { list.first().map(|x| x.1.clone()).ok_or(Error::Msg("No shell was found.".into()))? } else { shell.to_string() };
    let e = |x: anyhow_like::E| Error::Msg(x.0);
    let p = native_pty_system().openpty(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 }).map_err(|x| e(x.into()))?;
    let mut c = CommandBuilder::new(&prog);
    c.env("TERM", "xterm-256color"); c.env("COLORTERM", "truecolor");
    if let Some(d) = cwd.map(Into::into).or_else(std::env::home_dir) { if d.is_dir() { c.cwd(d); } }
    let mut child = match p.slave.spawn_command(c) { Ok(c) => c, Err(x) => return err(format!("Could not start {prog}: {x}")) };
    drop(p.slave);
    let mut rd = p.master.try_clone_reader().map_err(|x| e(x.into()))?;
    let mut wr = p.master.take_writer().map_err(|x| e(x.into()))?;
    let mut killer = child.clone_killer();
    let (term, out, mut rx) = pair(sink);
    let rt = tokio::runtime::Handle::current();
    let (done, ended) = std::sync::mpsc::channel::<String>();
    let wake = term.cmd.clone();
    std::thread::spawn(move || {
        let st = child.wait().map(|s| format!("Shell ended ({}).", s.exit_code())).unwrap_or_else(|x| x.to_string());
        let _ = done.send(st);
        // ConPTY only reports the end once its handle is closed.
        if cfg!(windows) { std::thread::sleep(std::time::Duration::from_millis(300)); let _ = wake.blocking_send(Cmd::Close); }
    });
    std::thread::spawn(move || {
        let mut b = vec![0; 32 * 1024];
        while let Ok(n) = rd.read(&mut b) { if n == 0 { break } rt.block_on(out.data(bytes::Bytes::copy_from_slice(&b[..n]))); }
        out.exit(ended.recv().unwrap_or_else(|_| "Shell ended.".into()));
    });
    std::thread::spawn(move || {
        let master = p.master;
        while let Some(m) = rx.blocking_recv() {
            match m {
                Cmd::Write(d) => if wr.write_all(&d).and_then(|_| wr.flush()).is_err() { break },
                Cmd::Resize(c, r) => { let _ = master.resize(PtySize { rows: r, cols: c, pixel_width: 0, pixel_height: 0 }); }
                Cmd::Close => break,
            }
        }
        let _ = killer.kill();
    });
    Ok(term)
}
mod anyhow_like { pub struct E(pub String); impl<T: std::fmt::Display> From<T> for E { fn from(x: T) -> Self { E(x.to_string()) } } }
#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::term::Event;
    use std::sync::{Arc, Mutex};
    #[tokio::test(flavor = "multi_thread")]
    async fn shell_echoes_and_exits() {
        let got = Arc::new(Mutex::new((vec![], None))); let g = got.clone();
        let t = open("/bin/sh", None, 80, 24, Arc::new(move |e| match e { Event::Data(b) => g.lock().unwrap().0.extend(b), Event::Exit(s) => g.lock().unwrap().1 = Some(s), _ => {} })).unwrap();
        t.resize(101, 31).await;
        t.write("stty size; echo r$((40+2))é; exit 3\n").await;
        for _ in 0..100 { tokio::time::sleep(std::time::Duration::from_millis(30)).await; if got.lock().unwrap().1.is_some() { break } }
        let g = got.lock().unwrap(); let s = String::from_utf8_lossy(&g.0);
        assert!(s.contains("31 101") && s.contains("r42é"), "{s}");
        assert_eq!(g.1.as_deref(), Some("Shell ended (3)."));
    }
}
