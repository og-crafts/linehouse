//! What a server is doing (CPU, memory, disk, network) and which folder a plain shell is in. Reads /proc only: nothing
//! is typed into the shell and nothing is installed. Linux servers; others simply report nothing.
use crate::{ssh::Conn, Result};
use serde::Serialize;
use std::time::Duration;

/// Counters, not rates: the window works out rates from two readings.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats { pub name: String, pub cpu_busy: u64, pub cpu_all: u64, pub mem_used: u64, pub mem_all: u64, pub disk_used: u64, pub disk_all: u64, pub net_in: u64, pub net_out: u64, pub uptime: u64, pub reply_ms: u32, pub cwd: Option<String> }

const READ: &str = r#"[ -r /proc/stat ] || exit 3
echo @name; cat /proc/sys/kernel/hostname; echo @stat; read -r l </proc/stat; echo "$l"
echo @mem; grep -E "^(MemTotal|MemAvailable):" /proc/meminfo; echo @up; cat /proc/uptime
echo @net; cat /proc/net/dev; echo @disk; df -Pk / 2>/dev/null"#;
/// Walks up to this connection's own sshd process and lists its children that have a terminal.
const SHELLS: &str = r#"p=$$; n=0; while [ "$n" -lt 8 ]; do n=$((n+1)); read -r s </proc/$p/stat || exit 3; s=${s##*) }; set -- $s; p=$2; read -r c </proc/$p/comm || exit 3
case "$c" in sshd*) break;; esac; [ "$p" -gt 1 ] || exit 3; done
for f in /proc/[0-9]*/stat; do { read -r s <"$f"; } 2>/dev/null || continue; i=${s%% *}; s=${s##*) }; set -- $s; [ "$2" = "$p" ] && [ "$5" != 0 ] && echo "$i"; done; exit 0"#;

impl Conn {
    /// Process numbers of the shells this connection runs on a terminal.
    pub(crate) async fn shell_pids(&self) -> Option<Vec<u32>> {
        let (code, out) = self.script(SHELLS, Duration::from_secs(8)).await.ok()?;
        if code != Some(0) { return None }
        Some(String::from_utf8_lossy(&out).lines().filter_map(|l| l.trim().parse().ok()).collect())
    }
    /// Branch names of the repository at `dir`, for suggestions. Reads references only.
    pub async fn branches(&self, dir: &str) -> Result<Vec<String>> {
        if !dir.starts_with('/') || dir.chars().any(char::is_control) { return crate::err("Not a folder."); }
        let q = dir.replace('\'', "'\\''");
        let (_, out) = self.script(&format!("exec git --no-optional-locks -C '{q}' for-each-ref --count=300 --format='%(refname:short)' refs/heads 2>/dev/null"), Duration::from_secs(6)).await?;
        Ok(String::from_utf8_lossy(&out).lines().filter(|l| !l.chars().any(char::is_control)).map(Into::into).collect())
    }
    pub async fn stats(&self, pid: Option<u32>) -> Result<Option<Stats>> {
        let t = std::time::Instant::now();
        let reply = match tokio::time::timeout(Duration::from_secs(8), self.h.send_ping()).await { Ok(Ok(())) => (t.elapsed().as_millis() as u32).max(1), _ => 0 };
        let cwd = pid.map(|p| format!("\necho @cwd; readlink /proc/{p}/cwd")).unwrap_or_default();
        let (_, out) = self.script(&format!("{READ}{cwd}\nexit 0"), Duration::from_secs(8)).await?;
        Ok(parse(&String::from_utf8_lossy(&out)).map(|s| Stats { reply_ms: reply, ..s }))
    }
}
pub fn parse(t: &str) -> Option<Stats> {
    let (mut s, mut at, mut seen, mut cwd) = (Stats::default(), "", false, vec![]);
    for l in t.lines() {
        if at != "@cwd" { if let Some(k) = ["@name", "@stat", "@mem", "@up", "@net", "@disk", "@cwd"].into_iter().find(|k| *k == l) { at = k; continue } }
        let w: Vec<&str> = l.split_whitespace().collect();
        let n = |i: usize| w.get(i).and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
        match at {
            "@name" => s.name = l.chars().filter(|c| !c.is_control()).take(80).collect(),
            "@stat" if w.first() == Some(&"cpu") => {
                // user nice system idle iowait irq softirq steal (guest time is already inside user)
                let all: u64 = (1..=8).map(n).fold(0, u64::saturating_add);
                s.cpu_all = all; s.cpu_busy = all.saturating_sub(n(4)).saturating_sub(n(5)); seen = all > 0;
            }
            "@mem" => match w.first() { Some(&"MemTotal:") => s.mem_all = n(1).saturating_mul(1024), Some(&"MemAvailable:") => s.mem_used = s.mem_all.saturating_sub(n(1).saturating_mul(1024)), _ => {} },
            "@up" => s.uptime = w.first().and_then(|x| x.parse::<f64>().ok()).map(|x| x.max(0.) as u64).unwrap_or(0),
            "@net" => if let Some((dev, rest)) = l.split_once(':') {
                let d = dev.trim();
                // Only real cards: bridges and container links would count the same bytes twice.
                if !["lo", "veth", "docker", "br-", "virbr", "tun", "tap", "wg", "tailscale", "podman", "cni", "flannel", "dummy", "bond", "team"].iter().any(|p| d.starts_with(p)) {
                    let v: Vec<u64> = rest.split_whitespace().map(|x| x.parse().unwrap_or(0)).collect();
                    s.net_in = s.net_in.saturating_add(v.first().copied().unwrap_or(0)); s.net_out = s.net_out.saturating_add(v.get(8).copied().unwrap_or(0));
                }
            },
            "@disk" => if w.len() >= 6 && n(1) > 0 { s.disk_all = n(1).saturating_mul(1024); s.disk_used = n(2).saturating_mul(1024) },
            "@cwd" => cwd.push(l),
            _ => {}
        }
    }
    // Exactly one line: a folder name with a line break in it is not followed.
    if let [p] = cwd[..] { if p.starts_with('/') && !p.ends_with(" (deleted)") && !p.chars().any(char::is_control) { s.cwd = Some(p.into()) } }
    seen.then_some(s)
}
#[cfg(test)]
mod tests {
    use super::*;
    const T: &str = "@name\nhomelab\n@stat\ncpu  100 0 50 800 50 0 0 0 0 0\n@mem\nMemTotal:       16000 kB\nMemAvailable:    6000 kB\n@up\n3600.12 99.0\n@net\nInter-|   Receive\n face |bytes\n    lo: 9 0 0 0 0 0 0 0 9 0\n  eth0: 1000 1 0 0 0 0 0 0 2000 1 0\n veth1: 5 0 0 0 0 0 0 0 5 0\n@disk\nFilesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 510 490 51% /\n@cwd\n/home/om/a b\n";
    #[test]
    fn reads_the_numbers() {
        let s = parse(T).unwrap();
        assert_eq!((s.name.as_str(), s.cpu_busy, s.cpu_all, s.mem_used, s.mem_all), ("homelab", 150, 1000, 10000 * 1024, 16000 * 1024));
        assert_eq!((s.uptime, s.net_in, s.net_out, s.disk_used, s.disk_all), (3600, 1000, 2000, 510 * 1024, 1000 * 1024));
        assert_eq!(s.cwd.as_deref(), Some("/home/om/a b"));
    }
    #[test]
    fn odd_input_is_harmless() {
        assert_eq!(parse(""), None);
        assert_eq!(parse("@stat\nnonsense\n"), None);
        // a folder called "x<newline>@stat" does not change the numbers and is not followed
        let s = parse(&T.replace("/home/om/a b", "/tmp/x\n@stat\ncpu 1 1 1 1 1 1 1 1")).unwrap();
        assert_eq!((s.cpu_all, s.cwd), (1000, None));
        assert_eq!(parse(&T.replace("/home/om/a b", "/tmp/x (deleted)")).unwrap().cwd, None);
        assert_eq!(parse(&T.replace("cpu  100", "cpu 18446744073709551615")).unwrap().cpu_all, u64::MAX);
    }
}
