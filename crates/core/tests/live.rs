//! Against a real OpenSSH + tmux (lab/up.sh). Run with: LINEHOUSE_LAB=1 cargo test --test live -- --test-threads=1
use linehouse_core::{files::{Files, Over, Stop}, model::*, ssh::{self, Ask, Conn, Ctx}, term, tmux::{self, Action, Node, Tmux}, tunnel, vault::Vault, Error};
use std::{sync::{atomic::{AtomicUsize, Ordering}, Arc, Mutex}, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use zeroize::Zeroizing;

struct Bot { accept: bool, secret: Option<String>, hosts: AtomicUsize, secrets: AtomicUsize }
#[async_trait::async_trait]
impl Ask for Bot {
    async fn host_key(&self, _h: &str, _p: u16, _k: &str, f: &str) -> bool { assert!(f.starts_with("SHA256:")); self.hosts.fetch_add(1, Ordering::SeqCst); self.accept }
    async fn secret(&self, _q: &ssh::Question<'_>) -> Option<Zeroizing<String>> { self.secrets.fetch_add(1, Ordering::SeqCst); self.secret.clone().map(Zeroizing::new) }
}
fn lab() -> bool { std::env::var("LINEHOUSE_LAB").is_ok() }
fn key(n: &str) -> String { format!("{}/../../lab/{n}", env!("CARGO_MANIFEST_DIR")) }
fn sess() -> Session { Session { id: "a".into(), host: "127.0.0.1".into(), port: 2231, user: "tess".into(), key_path: key("key"), use_agent: false, ..Default::default() } }
fn ctx(d: &std::path::Path, accept: bool, secret: Option<&str>) -> (Ctx, Arc<Bot>) {
    let b = Arc::new(Bot { accept, secret: secret.map(Into::into), hosts: 0.into(), secrets: 0.into() });
    (Ctx { known: d.join("kh"), vault: Arc::new(Vault::load(d.join("v.json")).unwrap()), ask: b.clone(), lookup: Arc::new(|_| Ok(sess())) }, b)
}
async fn conn() -> (tempfile::TempDir, Arc<Conn>) { let d = tempfile::tempdir().unwrap(); let c = ssh::connect(&ctx(d.path(), true, None).0, &sess()).await.unwrap(); (d, c) }
async fn until(s: u64, what: &str, mut f: impl FnMut() -> bool) { for _ in 0..s * 20 { if f() { return } tokio::time::sleep(Duration::from_millis(50)).await } panic!("timed out: {what}") }

#[tokio::test(flavor = "multi_thread")]
async fn host_keys() {
    if !lab() { return }
    let d = tempfile::tempdir().unwrap();
    let (c, b) = ctx(d.path(), false, None);
    assert!(matches!(ssh::connect(&c, &sess()).await, Err(Error::HostKeyRefused)));
    assert!(!d.path().join("kh").exists());
    let (c, b2) = ctx(d.path(), true, None);
    ssh::connect(&c, &sess()).await.unwrap(); ssh::connect(&c, &sess()).await.unwrap();
    assert_eq!((b.hosts.load(Ordering::SeqCst), b2.hosts.load(Ordering::SeqCst)), (1, 1));
    // another key saved for this host: blocked without asking
    std::fs::write(d.path().join("kh"), "[127.0.0.1]:2231 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3aLq454yWBdwLWbieU1ebz9/cu7/QEXn9OIeZJ\n").unwrap();
    assert!(matches!(ssh::connect(&c, &sess()).await, Err(Error::HostKeyChanged { .. })));
    assert_eq!(b2.hosts.load(Ordering::SeqCst), 1);
}
#[tokio::test(flavor = "multi_thread")]
async fn sign_in() {
    if !lab() { return }
    let d = tempfile::tempdir().unwrap();
    let pw = Session { key_path: String::new(), ..sess() };
    let (c, b) = ctx(d.path(), true, Some("tess-password"));
    ssh::connect(&c, &pw).await.unwrap(); assert_eq!(b.secrets.load(Ordering::SeqCst), 1);
    let (c, _) = ctx(d.path(), true, Some("wrong"));
    assert!(ssh::connect(&c, &pw).await.is_err());
    // saved in the vault: nothing is asked
    let (c, b) = ctx(d.path(), true, None);
    c.vault.create("master password").unwrap();
    let id = c.vault.put(None, "tess-password").unwrap();
    ssh::connect(&c, &Session { password_id: Some(id.clone()), ..pw.clone() }).await.unwrap(); assert_eq!(b.secrets.load(Ordering::SeqCst), 0);
    c.vault.lock();
    assert!(matches!(ssh::connect(&c, &Session { password_id: Some(id), ..pw }).await, Err(Error::Locked)));
    // encrypted key
    let (c, b) = ctx(d.path(), true, Some("open sesame"));
    ssh::connect(&c, &Session { key_path: key("keyenc"), ..sess() }).await.unwrap(); assert_eq!(b.secrets.load(Ordering::SeqCst), 1);
}
#[tokio::test(flavor = "multi_thread")]
async fn jump_and_loops() {
    if !lab() { return }
    let d = tempfile::tempdir().unwrap(); let (c, _) = ctx(d.path(), true, None);
    let inner = Session { host: "127.0.0.1".into(), port: 22, jump: Some("a".into()), ..sess() };
    let k = ssh::connect(&c, &inner).await.unwrap();
    assert_eq!(k.run("echo $((6*7))").await.unwrap(), (Some(0), b"42\n".to_vec()));
    let me = Session { jump: Some("x".into()), ..sess() }; let m2 = me.clone();
    let (mut c, _) = ctx(d.path(), true, None); c.lookup = Arc::new(move |_| Ok(m2.clone()));
    assert!(ssh::connect(&c, &me).await.is_err());
}
#[tokio::test(flavor = "multi_thread")]
async fn shell_flood_is_complete() {
    if !lab() { return }
    let (_d, c) = conn().await;
    let got = Arc::new(Mutex::new(vec![])); let end = Arc::new(Mutex::new(None));
    let (g, e) = (got.clone(), end.clone()); let slot: Arc<Mutex<Option<term::Term>>> = Default::default(); let s2 = slot.clone();
    let t = c.shell(100, 30, Arc::new(move |ev| match ev { term::Event::Data(b) => { let n = b.len(); g.lock().unwrap().extend(b); if let Some(t) = &*s2.lock().unwrap() { t.ack(n) } } term::Event::Exit(w) => *e.lock().unwrap() = Some(w), _ => {} })).await.unwrap();
    *slot.lock().unwrap() = Some(t.clone());
    t.ack(1 << 20);
    t.write("stty -echo; stty size; seq 1 300000; exit 5\n").await;
    until(40, "flood", || end.lock().unwrap().is_some()).await;
    let s = String::from_utf8_lossy(&got.lock().unwrap()).to_string();
    let n: Vec<u32> = s.lines().filter_map(|l| l.trim().parse().ok()).collect();
    assert_eq!(n, (1..=300000).collect::<Vec<_>>()); assert!(s.contains("30 100"));
    assert_eq!(end.lock().unwrap().as_deref(), Some("Session ended (5)."));
}
#[tokio::test(flavor = "multi_thread")]
async fn files() {
    if !lab() { return }
    let (d, c) = conn().await; let f = Files::open(&c).await.unwrap();
    let home = f.real(".").await.unwrap(); let base = format!("{home}/t-{}", std::process::id()); f.mkdir(&base).await.unwrap();
    let p = |n: &str| format!("{base}/{n}");
    let data: Vec<u8> = (0..9_000_000u32).map(|i| (i.wrapping_mul(2654435761) >> 13) as u8).collect();
    let l = d.path().join("up.bin"); std::fs::write(&l, &data).unwrap();
    let no = Stop::default(); let pr: linehouse_core::files::Progress = Arc::new(|_, _| {});
    f.upload(&l, &p("é x.bin"), Over::No, &no, &pr).await.unwrap();
    assert!(f.upload(&l, &p("é x.bin"), Over::No, &no, &pr).await.is_err());
    f.chmod(&p("é x.bin"), 0o640).await.unwrap();
    f.upload(&l, &p("é x.bin"), Over::Replace, &no, &pr).await.unwrap();
    assert_eq!(f.list(&base).await.unwrap()[0].mode, 0o640);
    // stop part way, then resume
    let to = d.path().join("down.bin"); let stop = Arc::new(Stop::default()); let s2 = stop.clone();
    let pr2: linehouse_core::files::Progress = Arc::new(move |a, _| if a > 3_000_000 { s2.stop() });
    assert!(f.download(&p("é x.bin"), &to, Over::No, &stop, &pr2).await.is_err()); assert!(!to.exists());
    let first = Arc::new(Mutex::new(0u64)); let f2 = first.clone();
    let pr3: linehouse_core::files::Progress = Arc::new(move |a, _| { let mut x = f2.lock().unwrap(); if *x == 0 { *x = a } });
    f.download(&p("é x.bin"), &to, Over::No, &no, &pr3).await.unwrap();
    assert!(*first.lock().unwrap() > 3_000_000, "did not resume"); assert!(std::fs::read(&to).unwrap() == data);
    // a changed remote file is never resumed into a mix
    std::fs::remove_file(&to).unwrap(); let stop = Stop::default(); stop.stop();
    assert!(f.download(&p("é x.bin"), &to, Over::No, &stop, &pr2).await.is_err());
    c.run(&format!("head -c 5000000 /dev/zero > '{}'", p("é x.bin"))).await.unwrap();
    f.download(&p("é x.bin"), &to, Over::No, &no, &pr).await.unwrap(); assert!(std::fs::read(&to).unwrap() == vec![0; 5_000_000]);
    // editing
    c.run(&format!("printf one > {0}; chmod 600 {0}", p("e.txt"))).await.unwrap();
    let (t, st) = f.read_text(&p("e.txt")).await.unwrap(); assert_eq!(t, "one");
    let st2 = f.write_text(&p("e.txt"), "two é", &st, false).await.unwrap();
    c.run(&format!("printf other-text > {}", p("e.txt"))).await.unwrap();
    assert!(f.write_text(&p("e.txt"), "three", &st2, false).await.unwrap_err().to_string().starts_with("changed:"));
    assert_eq!(c.run(&format!("cat {}", p("e.txt"))).await.unwrap().1, b"other-text");
    assert!(f.remove(&base).await.is_err(), "a folder with content must not be removed");
    assert!(f.rename(&p("e.txt"), &p("é x.bin")).await.is_err());
    assert!(f.list(&base).await.unwrap().iter().all(|e| !e.name.contains("linehouse-")), "temporary files left");
    c.run(&format!("rm -r {base}")).await.unwrap();
}
#[tokio::test(flavor = "multi_thread")]
async fn tunnels() {
    if !lab() { return }
    let (_d, c) = conn().await;
    let def = |kind, to: u16| TunnelDef { name: String::new(), id: "t".into(), kind, bind: String::new(), bind_port: 0, to_host: "127.0.0.1".into(), to_port: to, auto_start: false };
    let banner = |p: u16| async move { let mut s = tokio::net::TcpStream::connect(("127.0.0.1", p)).await.unwrap(); let mut b = [0; 7]; s.read_exact(&mut b).await.unwrap(); b };
    let t = tunnel::start(c.clone(), def(TunnelKind::Local, 22)).await.unwrap();
    for _ in 0..5 { assert_eq!(&banner(t.port).await, b"SSH-2.0"); }
    let p = t.port; t.stop().await; tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(tokio::net::TcpStream::connect(("127.0.0.1", p)).await.is_err());
    let t = tunnel::start(c.clone(), def(TunnelKind::Dynamic, 0)).await.unwrap();
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", t.port)).await.unwrap();
    s.write_all(&[5, 1, 0, 5, 1, 0, 3, 9]).await.unwrap(); s.write_all(b"localhost\0\x16").await.unwrap();
    let mut b = [0; 2 + 10 + 7]; s.read_exact(&mut b).await.unwrap(); assert_eq!(&b[..3], &[5, 0, 5]); assert_eq!(b[3], 0); assert_eq!(&b[12..], b"SSH-2.0");
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap(); let lp = l.local_addr().unwrap().port();
    tokio::spawn(async move { loop { let (mut s, _) = l.accept().await.unwrap(); s.write_all(b"from-home").await.unwrap(); } });
    let r = tunnel::start(c.clone(), def(TunnelKind::Remote, lp)).await.unwrap();
    let out = c.run(&format!("bash -c 'exec 3<>/dev/tcp/127.0.0.1/{}; head -c 9 <&3'", r.port)).await.unwrap().1;
    assert_eq!(out, b"from-home"); r.stop().await;
}
struct Scr { data: Arc<Mutex<Vec<u8>>>, resets: Arc<AtomicUsize>, t: term::Term }
async fn pane(t: &Tmux, id: u32) -> Scr {
    let data: Arc<Mutex<Vec<u8>>> = Default::default(); let resets: Arc<AtomicUsize> = Default::default(); let (d, r) = (data.clone(), resets.clone());
    let slot: Arc<Mutex<Option<term::Term>>> = Default::default(); let s = slot.clone();
    let term = t.open(id, Arc::new(move |e| match e { term::Event::Data(b) => { d.lock().unwrap().extend(&b); if let Some(t) = &*s.lock().unwrap() { t.ack(b.len()) } } term::Event::Reset(b) => { *d.lock().unwrap() = b.to_vec(); r.fetch_add(1, Ordering::SeqCst); } _ => {} })).await.unwrap();
    *slot.lock().unwrap() = Some(term.clone());
    Scr { data, resets, t: term }
}
impl Scr { fn has(&self, s: &str) -> bool { String::from_utf8_lossy(&self.data.lock().unwrap()).contains(s) } }
type Evs = Arc<Mutex<Vec<tmux::Event>>>;
async fn attach(c: &Arc<Conn>, name: &str) -> (Tmux, Evs) {
    let ev: Evs = Default::default(); let e = ev.clone();
    (Tmux::attach(c.clone(), name, "labtag", 120, 40, Arc::new(move |x| e.lock().unwrap().push(x))).await.unwrap(), ev)
}
fn wins(e: &Evs) -> Vec<tmux::Window> { e.lock().unwrap().iter().rev().find_map(|x| if let tmux::Event::Windows { windows, .. } = x { Some(windows.clone()) } else { None }).unwrap_or_default() }
fn ids(n: &Node) -> Vec<u32> { match n { Node::Pane { id, .. } => vec![*id], Node::Row { kids, .. } | Node::Col { kids, .. } => kids.iter().flat_map(ids).collect() } }
#[tokio::test(flavor = "multi_thread")]
async fn stats_and_folders() {
    if !lab() { return }
    let (_d, c) = conn().await;
    let st = c.stats(None).await.unwrap().unwrap();
    assert!(st.cpu_all > 0 && st.mem_all > st.mem_used && st.disk_all > 0 && st.uptime > 0 && st.cwd.is_none(), "{st:?}");
    // branches, also in a folder whose name is hostile; the name is never run
    c.run("rm -rf /tmp/g /tmp/ran; cd /tmp && mkdir g && cd g && mkdir \"a'; cd ..; >ran; '\" && cd a* && git init -q -b main . && git -c user.name=a -c user.email=a@b commit -q --allow-empty -m x && git branch feature/x").await.unwrap();
    let gd = String::from_utf8(c.run("cd /tmp/g/a* && pwd").await.unwrap().1).unwrap();
    assert_eq!(c.branches(gd.trim_end()).await.unwrap(), ["feature/x", "main"]);
    assert_ne!(c.run("ls ~/ran /tmp/ran /tmp/g/ran 2>/dev/null | grep -q .").await.unwrap().0, Some(0), "the folder name was run");
    assert!(c.branches("/tmp\nx").await.is_err());
    // two plain shells on one connection: each has its own folder, and nothing was typed for it
    c.run("mkdir -p '/tmp/fo l/é' /tmp/two").await.unwrap();
    let seen: Arc<Mutex<Vec<u8>>> = Default::default(); let sk = seen.clone();
    let (a, pa) = c.shell_pid(80, 24, Arc::new(move |e| if let term::Event::Data(b) = e { sk.lock().unwrap().extend(&b) })).await.unwrap();
    let (b, pb) = c.shell_pid(80, 24, Arc::new(|_| {})).await.unwrap();
    until(10, "pids", || pa.get().is_some() && pb.get().is_some()).await;
    assert!(!String::from_utf8_lossy(&seen.lock().unwrap()).contains("proc"));
    a.write("cd '/tmp/fo l/é'\n").await; b.write("cd /tmp/two\n").await; tokio::time::sleep(Duration::from_millis(600)).await;
    let cwd = |p: ssh::Pid| { let c = c.clone(); async move { c.stats(p.get().copied()).await.unwrap().unwrap().cwd } };
    assert_eq!((cwd(pa.clone()).await.as_deref(), cwd(pb.clone()).await.as_deref()), (Some("/tmp/fo l/é"), Some("/tmp/two")));
    // a gone folder and a folder with a line break are not followed
    b.write("rmdir /tmp/two\n").await; tokio::time::sleep(Duration::from_millis(400)).await; assert_eq!(cwd(pb.clone()).await, None);
    b.write("mkdir -p $'/tmp/x\\n%exit'; cd $'/tmp/x\\n%exit'\n").await; tokio::time::sleep(Duration::from_millis(400)).await; assert_eq!(cwd(pb).await, None);
    a.close().await; b.close().await;
    let f = Files::open(&c).await.unwrap(); let n = format!("/tmp/new-{}", std::process::id());
    f.create(&n).await.unwrap(); assert!(f.create(&n).await.is_err(), "must not replace");
    // tmux tells by itself
    c.run("tmux kill-server").await.unwrap(); tokio::time::sleep(Duration::from_millis(500)).await;
    let (t, e) = attach(&c, "fol").await; until(10, "windows", || wins(&e).len() == 1).await;
    let id = ids(&wins(&e)[0].layout)[0]; let p = pane(&t, id).await;
    let at = |w: &str| e.lock().unwrap().iter().rev().find_map(|x| if let tmux::Event::Path { pane, path } = x { Some(*pane == id && path == w) } else { None }).unwrap_or(false);
    p.t.write("cd '/tmp/fo l/é'\n").await; until(10, "tmux folder", || at("/tmp/fo l/é")).await;
    p.t.write("cd $'/tmp/x\\n%exit'\n").await; tokio::time::sleep(Duration::from_millis(2500)).await; assert!(at("/tmp/fo l/é"), "a name with a line break is not followed");
    p.t.write("cd /usr; echo still$((1+1))here\n").await; until(10, "still attached", || at("/usr") && p.has("still2here")).await;
    c.run("tmux kill-server").await.unwrap();
}
#[tokio::test(flavor = "multi_thread")]
async fn tmux_native() {
    if !lab() { return }
    let (_d, c) = conn().await; c.run("tmux kill-server").await.unwrap(); tokio::time::sleep(Duration::from_millis(500)).await;
    let p = tmux::probe(&c).await.unwrap().unwrap(); assert!(p.native && p.sessions.is_empty()); println!("{}", p.version);
    let (t, e) = attach(&c, "wo'rk").await;
    until(10, "windows", || wins(&e).len() == 1).await;
    let a = ids(&wins(&e)[0].layout)[0]; let pa = pane(&t, a).await;
    pa.t.write("stty size; echo r$((40+2))é漢🙂\n").await;
    until(10, "echo", || pa.has("r42é漢🙂") && pa.has("40 120")).await;
    t.act(Action::Split { pane: a, down: false }).await.unwrap(); t.act(Action::NewWindow).await.unwrap();
    until(10, "split", || wins(&e).len() == 2 && ids(&wins(&e)[0].layout).len() == 2).await;
    let w = wins(&e)[0].id;
    t.act(Action::RenameWindow { window: w, name: "it's; kill-server #{x}".into() }).await.unwrap();
    until(10, "rename", || wins(&e).iter().any(|x| x.name.contains("it's; kill-server"))).await;
    assert!(t.act(Action::KillPane { pane: 9999 }).await.is_err());
    // raw input: every byte except the ones the line discipline would act on
    let b = ids(&wins(&e)[0].layout)[1]; let pb = pane(&t, b).await;
    pb.t.write("perl /recv.pl /tmp/rc\n").await; until(10, "recv", || pb.has("READY")).await;
    let all: Vec<u8> = (0..=255).collect(); pb.t.write(all.clone()).await; tokio::time::sleep(Duration::from_millis(800)).await;
    let want: String = all.iter().map(|x| format!("{x:02x}")).collect();
    assert_eq!(String::from_utf8(c.run("cat /tmp/rc").await.unwrap().1).unwrap(), want);
    let text = "l1 \"q\" $HOME \\ #{x} ; é\n\tl2\nend"; let long = format!("{text}{}", "ab 'c' $ \\ é\n".repeat(900));
    t.paste(b, long.clone()).await; tokio::time::sleep(Duration::from_millis(1500)).await;
    let got = String::from_utf8(c.run("cat /tmp/rc").await.unwrap().1).unwrap(); let got = got[want.len()..].to_string();
    let exp: String = long.replace('\n', "\r").bytes().map(|x| format!("{x:02x}")).collect();
    assert!(got == exp, "paste differs: {} vs {} chars; starts {}", got.len(), exp.len(), &got[..got.len().min(160)]);
    // drop the connection without saying goodbye, return, and the job is still there
    pa.t.write("clear; for i in $(seq 1 100000); do echo \"N$i\"; sleep 0.01; done\n").await; until(10, "job", || pa.has("N50\r\n")).await;
    c.bye().await; until(10, "lost", || e.lock().unwrap().iter().any(|x| matches!(x, tmux::Event::Exit { lost: true, .. }))).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    let (_d2, c2) = conn().await; let (t2, e2) = attach(&c2, "wo'rk").await;
    until(10, "back", || wins(&e2).len() == 2).await; assert_eq!(ids(&wins(&e2)[0].layout), [a, b]);
    let pa2 = pane(&t2, a).await; until(10, "more", || pa2.has("N200\r\n")).await;
    let s = String::from_utf8_lossy(&pa2.data.lock().unwrap()).to_string();
    let n: Vec<u32> = s.split("\r\n").filter_map(|l| l.trim_start_matches(|c: char| c != 'N').strip_prefix('N')?.parse().ok()).collect();
    assert!(n.windows(2).all(|w| w[1] == w[0] + 1) && n.len() > 100, "gap or repeat {:?}", n.windows(2).find(|w| w[1] != w[0] + 1));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(c2.run("tmux list-clients -F x | wc -l").await.unwrap().1, b"1\n", "stale client left");
    t2.act(Action::Detach).await.ok(); until(10, "detach", || e2.lock().unwrap().iter().any(|x| matches!(x, tmux::Event::Exit { lost: false, .. }))).await;
    c2.run("tmux kill-server").await.unwrap();
}
#[tokio::test(flavor = "multi_thread")]
async fn tmux_slow_pane_recovers() {
    if !lab() { return }
    let (_d, c) = conn().await; let (t, e) = attach(&c, "flood").await; until(10, "win", || !wins(&e).is_empty()).await;
    let a = ids(&wins(&e)[0].layout)[0];
    let data: Arc<Mutex<Vec<u8>>> = Default::default(); let d = data.clone(); let pend = Arc::new(AtomicUsize::new(0)); let p2 = pend.clone();
    let term = t.open(a, Arc::new(move |ev| match ev { term::Event::Data(b) => { p2.fetch_add(b.len(), Ordering::SeqCst); d.lock().unwrap().extend(&b) } term::Event::Reset(b) => *d.lock().unwrap() = b.to_vec(), _ => {} })).await.unwrap();
    term.write("clear; seq -f L%.0f 1 600000; echo DONE''X\n").await; // the UI acknowledges nothing meanwhile
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert!(data.lock().unwrap().len() < 2 << 20, "unbounded");
    t.act(Action::SelectPane { pane: a }).await.expect("other commands still work");
    let t3 = term.clone(); let p3 = pend.clone();
    tokio::spawn(async move { loop { t3.ack(p3.swap(0, Ordering::SeqCst)); tokio::time::sleep(Duration::from_millis(10)).await; } });
    until(20, "end of flood", || String::from_utf8_lossy(&data.lock().unwrap()).contains("DONEX")).await;
    let s = String::from_utf8_lossy(&data.lock().unwrap()).to_string();
    let n: Vec<u32> = s.split("\r\n").filter_map(|l| l.strip_prefix('L')?.parse().ok()).collect();
    assert!(n.last() == Some(&600000) && n.windows(2).all(|w| w[1] == w[0] + 1), "{:?}", n.windows(2).find(|w| w[1] != w[0] + 1));
    t.act(Action::KillSession).await.ok();
}
/// Run with the lab on tmux 3.0a and LINEHOUSE_OLD=1.
#[tokio::test(flavor = "multi_thread")]
async fn tmux_too_old_is_refused() {
    if std::env::var("LINEHOUSE_OLD").is_err() { return }
    let (_d, c) = conn().await;
    assert!(!tmux::probe(&c).await.unwrap().unwrap().native);
    assert!(Tmux::attach(c, "x", "labtag", 80, 24, Arc::new(|_| {})).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn folders_keys_and_x11() {
    if !lab() { return }
    let (d, c) = conn().await; let f = Files::open(&c).await.unwrap(); let st = Stop::default(); let pr: linehouse_core::files::Progress = Arc::new(|_, _| {});
    let up = d.path().join("up"); std::fs::create_dir_all(up.join("a/b")).unwrap(); std::fs::write(up.join("x"), "1").unwrap(); std::fs::write(up.join("a/b/y"), vec![9u8; 300_000]).unwrap();
    let r = format!("/tmp/t-{}", std::process::id());
    f.upload_tree(&up, &r, Over::No, &st, &pr).await.unwrap();
    // again: refused, then only what is missing
    assert!(f.upload_tree(&up, &r, Over::No, &st, &pr).await.unwrap_err().to_string().starts_with("exists:")); f.upload_tree(&up, &r, Over::Skip, &st, &pr).await.unwrap(); f.upload_tree(&up, &r, Over::Replace, &st, &pr).await.unwrap();
    c.run(&format!("ln -s /etc {r}/link")).await.unwrap();
    assert_eq!(f.download_tree(&r, &d.path().join("down"), Over::No, &st, &pr).await.unwrap(), 1);
    assert_eq!(std::fs::read(d.path().join("down/a/b/y")).unwrap(), vec![9u8; 300_000]);
    f.upload_from(&b"abc"[..], 3, &format!("{r}/s"), Over::No, &st, &pr).await.unwrap(); assert!(f.upload_from(&b"ab"[..], 3, &format!("{r}/t"), Over::No, &st, &pr).await.is_err() && !f.list(&r).await.unwrap().iter().any(|e| e.name.starts_with('t') || e.name.contains("linehouse-")));
    f.remove_tree(&r, &st).await.unwrap(); assert!(f.list(&r).await.is_err()); assert!(f.list("/etc").await.unwrap().len() > 5);
    assert!(f.remove_tree("/", &st).await.is_err());
    let k = d.path().join("new"); let line = linehouse_core::keys::generate(&k, "t", "").unwrap();
    for _ in 0..2 { linehouse_core::keys::install(&c, &line).await.unwrap(); }
    let (_, n) = c.run(&format!("grep -cF '{line}' ~/.ssh/authorized_keys")).await.unwrap(); assert_eq!(n, b"1\n");
    let (x, _) = ctx(d.path(), true, None);
    let s2 = ssh::connect(&x, &Session { key_path: k.display().to_string(), x11: true, compress: true, ..sess() }).await.unwrap();
    let got = Arc::new(Mutex::new(vec![])); let g = got.clone();
    let t = s2.shell(80, 24, Arc::new(move |e| if let term::Event::Data(b) = e { g.lock().unwrap().extend(b) })).await.unwrap();
    t.write("echo D=$DISPLAY=\n").await;
    until(5, "DISPLAY", || String::from_utf8_lossy(&got.lock().unwrap()).contains("D=localhost:10")).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn preview_end_and_pause() {
    if !lab() { return }
    let (d, c) = conn().await;
    c.run("tmux -f /dev/null new-session -d -s 'prev iew' 'printf \"one\\ntwo\\033[31m red\\n\"; sleep 60'").await.unwrap(); tokio::time::sleep(Duration::from_millis(700)).await;
    let p = tmux::probe(&c).await.unwrap().unwrap(); assert!(p.sessions.iter().any(|s| s.name == "prev iew" && s.idle < 120), "{p:?}");
    assert_eq!(tmux::preview(&c, "prev iew").await.unwrap(), ["one", "two red"]);
    tmux::end(&c, "prev iew").await.unwrap(); assert!(tmux::end(&c, "prev").await.is_err() && !tmux::probe(&c).await.unwrap().unwrap().sessions.iter().any(|s| s.name == "prev iew"));
    // paused: no progress; going on finishes it
    let f = Arc::new(Files::open(&c).await.unwrap()); let l = d.path().join("big"); std::fs::write(&l, vec![7; 3_000_000]).unwrap();
    let (st, n) = (Arc::new(Stop::default()), Arc::new(AtomicUsize::new(0))); st.pause(true);
    let (f2, s2, n2, l2) = (f.clone(), st.clone(), n.clone(), l.clone());
    let j = tokio::spawn(async move { let pr: linehouse_core::files::Progress = Arc::new(move |x, _| n2.store(x as usize, Ordering::SeqCst)); f2.upload(&l2, "/tmp/paused", Over::Replace, &s2, &pr).await });
    tokio::time::sleep(Duration::from_millis(800)).await; assert_eq!(n.load(Ordering::SeqCst), 0); st.pause(false); j.await.unwrap().unwrap(); assert_eq!(n.load(Ordering::SeqCst), 3_000_000); c.run("rm /tmp/paused").await.unwrap();
}
