//! Reading sessions from other formats. Passwords are never imported.
use crate::model::*;
pub struct Found { pub sessions: Vec<Session>, pub skipped: Vec<String> }

/// OpenSSH client config: Host blocks without wildcards. Include and Match are listed as skipped.
pub fn openssh(text: &str) -> Found {
    let (mut out, mut skipped): (Vec<(String, Session, Option<String>)>, Vec<String>) = (vec![], vec![]);
    let mut cur: Vec<usize> = vec![];
    for raw in text.lines() {
        let l = raw.trim();
        if l.is_empty() || l.starts_with('#') { continue }
        let (k, v) = match l.split_once(|c: char| c.is_whitespace() || c == '=') { Some((k, v)) => (k.to_lowercase(), v.trim().trim_start_matches('=').trim().trim_matches('"').to_string()), None => continue };
        match k.as_str() {
            "host" => {
                cur.clear();
                for n in v.split_whitespace() {
                    if n.contains(['*', '?', '!']) { skipped.push(format!("Host {n} (pattern)")); continue }
                    cur.push(out.len());
                    out.push((n.into(), Session { id: uuid::Uuid::new_v4().to_string(), name: n.into(), host: n.into(), ..Default::default() }, None));
                }
            }
            "match" => { cur.clear(); skipped.push(l.into()) }
            "include" => skipped.push(l.into()),
            _ => for &i in &cur {
                let (_, s, j) = &mut out[i];
                match k.as_str() {
                    "hostname" => s.host = v.replace("%h", &s.name),
                    "user" => s.user = v.clone(),
                    "port" => s.port = v.parse().unwrap_or(22),
                    "identityfile" if s.key_path.is_empty() => s.key_path = v.clone(),
                    "forwardagent" => s.agent_forward = v.eq_ignore_ascii_case("yes"),
                    "proxyjump" if !v.eq_ignore_ascii_case("none") => *j = Some(v.clone()),
                    "proxycommand" => skipped.push(format!("{}: ProxyCommand", s.name)),
                    _ => {}
                }
            },
        }
    }
    let ids: Vec<(String, String)> = out.iter().map(|(n, s, _)| (n.clone(), s.id.clone())).collect();
    for (n, s, j) in &mut out {
        if let Some(j) = j { match ids.iter().find(|(x, _)| x == j) { Some((_, id)) => s.jump = Some(id.clone()), None => skipped.push(format!("{n}: jump host {j} is not one of the hosts")) } }
    }
    Found { sessions: out.into_iter().map(|x| x.1).collect(), skipped }
}
/// PuTTY .reg export.
pub fn putty(text: &str) -> Found {
    let (mut sessions, mut skipped) = (vec![], vec![]);
    let mut cur: Option<(Session, String)> = None;
    let mut push = |c: Option<(Session, String)>| if let Some((s, p)) = c {
        if p != "ssh" { skipped.push(format!("{} ({p})", s.name)) } else if s.host.is_empty() { skipped.push(format!("{} (no host)", s.name)) } else { sessions.push(s) }
    };
    for l in text.lines().map(|l| l.trim().trim_start_matches('\u{feff}')) {
        if l.starts_with('[') {
            push(cur.take());
            if let Some(n) = l.strip_suffix(']').and_then(|l| l.split_once("\\PuTTY\\Sessions\\")).map(|x| x.1) {
                cur = Some((Session { id: uuid::Uuid::new_v4().to_string(), name: unpct(n), ..Default::default() }, "ssh".into()));
            }
        } else if let (Some((s, proto)), Some((k, v))) = (&mut cur, l.split_once('=')) {
            let sv = v.trim_matches('"').replace("\\\\", "\\");
            match k.trim_matches('"') {
                "HostName" => match sv.split_once('@') { Some((u, h)) => { s.user = u.into(); s.host = h.into() } None => s.host = sv },
                "UserName" if !sv.is_empty() => s.user = sv,
                "PortNumber" => s.port = v.strip_prefix("dword:").and_then(|x| u32::from_str_radix(x, 16).ok()).and_then(|x| x.try_into().ok()).unwrap_or(22),
                "PublicKeyFile" => s.key_path = sv,
                "Protocol" => *proto = sv,
                "AgentFwd" => s.agent_forward = v.ends_with('1'),
                _ => {}
            }
        }
    }
    push(cur.take());
    Found { sessions, skipped }
}
/// MobaXterm .mxtsessions / .ini bookmarks: SSH entries (type 0), with their folders.
pub fn moba(text: &str) -> Found {
    let (mut sessions, mut skipped, mut folder) = (vec![], vec![], String::new());
    for l in text.lines().map(str::trim) {
        if l.starts_with('[') { folder.clear(); continue }
        if let Some(v) = l.strip_prefix("SubRep=") { folder = v.replace('\\', "/"); continue }
        let Some((name, v)) = l.split_once('=') else { continue };
        if !v.trim_start().starts_with('#') { continue }
        let body = v.trim_start().trim_start_matches('#').splitn(3, '#').nth(1).unwrap_or("");
        let f: Vec<&str> = body.split('%').collect();
        if f.first() != Some(&"0") || f.len() < 4 || f[1].is_empty() { skipped.push(name.into()); continue }
        sessions.push(Session { id: uuid::Uuid::new_v4().to_string(), name: name.into(), folder: folder.clone(), host: f[1].into(), port: f[2].parse().unwrap_or(22), user: if f[3].starts_with('<') { String::new() } else { f[3].into() }, ..Default::default() });
    }
    Found { sessions, skipped }
}
fn unpct(s: &str) -> String {
    let b = s.as_bytes(); let (mut o, mut i) = (vec![], 0);
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() { if let Some(x) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) { o.push(x); i += 3; continue } }
        o.push(b[i]); i += 1;
    }
    String::from_utf8_lossy(&o).into()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ssh_config() {
        let f = openssh("Host *\n User x\nHost jump\n HostName 10.0.0.1\nHost web\n  HostName=web.example\n Port 2200\n User \"me\"\n ProxyJump jump\nMatch all\n User no\nInclude x\n");
        assert_eq!(f.sessions.len(), 2);
        let w = &f.sessions[1];
        assert_eq!((w.host.as_str(), w.port, w.user.as_str(), w.jump.as_ref()), ("web.example", 2200, "me", Some(&f.sessions[0].id)));
        assert_eq!(f.skipped.len(), 3);
    }
    #[test]
    fn putty_reg() {
        let f = putty("Windows Registry Editor Version 5.00\n\n[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\my%20box]\n\"HostName\"=\"me@box\"\n\"PortNumber\"=dword:000008ae\n\"Protocol\"=\"ssh\"\n\"PublicKeyFile\"=\"C:\\\\k.ppk\"\n[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\com]\n\"Protocol\"=\"serial\"\n");
        assert_eq!(f.sessions.len(), 1); assert_eq!(f.skipped, ["com (serial)"]);
        let s = &f.sessions[0];
        assert_eq!((s.name.as_str(), s.host.as_str(), s.user.as_str(), s.port, s.key_path.as_str()), ("my box", "box", "me", 2222, "C:\\k.ppk"));
    }
    #[test]
    fn moba_bookmarks() {
        let f = moba("[Bookmarks_1]\nSubRep=prod\\web\nImgNum=41\nw1=#109#0%10.0.0.5%2222%admin%%-1#x\nrd=#91#4%h%3389%u\n");
        assert_eq!(f.sessions.len(), 1); assert_eq!(f.skipped, ["rd"]);
        assert_eq!((f.sessions[0].folder.as_str(), f.sessions[0].port), ("prod/web", 2222));
    }
}
