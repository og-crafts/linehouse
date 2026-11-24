//! Sharing sessions through a folder (a synced drive, a Git checkout). Secrets and their ids never go there. A change
//! on both sides keeps both: ours stays, theirs arrives as a copy.
use crate::{model::Session, store::{write_atomic, Store}, Result};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

/// What both sides had after the last sync: session id -> content.
#[derive(Default, Serialize, Deserialize)]
pub struct Base(pub BTreeMap<String, String>);
#[derive(Default, Debug, PartialEq, Serialize)]
pub struct Report { pub sent: usize, pub received: usize, pub removed: usize, pub copies: Vec<String>, pub unreadable: Vec<String> }
fn shared(s: &Session) -> Result<String> { let mut s = s.clone(); s.password_id = None; s.passphrase_id = None; Ok(serde_json::to_string_pretty(&s)?) }
pub fn run(st: &Store, dir: &Path, base: &mut Base) -> Result<Report> {
    let mut r = Report::default();
    std::fs::create_dir_all(dir)?;
    let (list, _) = st.list()?;
    let mine: BTreeMap<String, Session> = list.into_iter().map(|s| (s.id.clone(), s)).collect();
    let mut theirs: BTreeMap<String, Session> = BTreeMap::new(); let mut unsure = std::collections::HashSet::new();
    for e in std::fs::read_dir(dir)? {
        let p = e?.path();
        let Some(id) = p.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_suffix(".outreach.json")).map(String::from) else { continue };
        match std::fs::read(&p).ok().and_then(|b| serde_json::from_slice::<Session>(&b).ok()) {
            Some(mut s) if s.id == id && s.format <= crate::model::FORMAT => {
                // Someone else's file may not choose which saved secret is used or what runs after sign-in without a look.
                s.password_id = None; s.passphrase_id = None; theirs.insert(id, s);
            }
            _ => { unsure.insert(id.clone()); r.unreadable.push(id) }
        }
    }
    let file = |id: &str| dir.join(format!("{id}.outreach.json"));
    let ids: std::collections::BTreeSet<String> = mine.keys().chain(theirs.keys()).cloned().collect();
    for id in ids {
        if unsure.contains(&id) { continue }
        let (m, t, b) = (mine.get(&id), theirs.get(&id), base.0.get(&id).cloned());
        let (ms, ts) = (m.map(shared).transpose()?, t.map(shared).transpose()?);
        if ms == ts { if let Some(x) = ms { base.0.insert(id, x); } continue }
        let receive = |t: &Session| -> Result<()> { let mut t = t.clone(); if let Some(m) = m { t.password_id = m.password_id.clone(); t.passphrase_id = m.passphrase_id.clone();
            // A saved password belongs to a host: a new target must not receive it silently.
            if (&m.host, m.port, &m.user) != (&t.host, t.port, &t.user) { t.password_id = None; t.passphrase_id = None; } } st.save(t)?; Ok(()) };
        match (ms, ts) {
            (Some(ms), None) => if b.as_ref() == Some(&ms) { st.delete(&id)?; base.0.remove(&id); r.removed += 1 } else { write_atomic(&file(&id), ms.as_bytes())?; base.0.insert(id, ms); r.sent += 1 },
            (None, Some(ts)) => if b.as_ref() == Some(&ts) { std::fs::remove_file(file(&id))?; base.0.remove(&id); r.removed += 1 } else { receive(t.unwrap())?; base.0.insert(id, ts); r.received += 1 },
            (Some(ms), Some(ts)) => {
                if b.as_ref() == Some(&ts) { write_atomic(&file(&id), ms.as_bytes())?; base.0.insert(id, ms); r.sent += 1 }
                else if b.as_ref() == Some(&ms) { receive(t.unwrap())?; base.0.insert(id, ts); r.received += 1 }
                else {
                    let mut c = t.unwrap().clone(); c.id = String::new(); c.name = format!("{} (other copy)", c.name); r.copies.push(c.name.clone());
                    let c = st.save(c)?; let cs = shared(&c)?; write_atomic(&file(&c.id), cs.as_bytes())?; base.0.insert(c.id, cs);
                    write_atomic(&file(&id), ms.as_bytes())?; base.0.insert(id, ms);
                }
            }
            (None, None) => {}
        }
    }
    Ok(r)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn two_machines() {
        let (da, db, f) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, b) = (Store::open(da.path()).unwrap(), Store::open(db.path()).unwrap()); let (mut ba, mut bb) = (Base::default(), Base::default());
        let s = a.save(Session { host: "h".into(), name: "one".into(), password_id: Some("v".into()), ..Default::default() }).unwrap();
        assert_eq!(run(&a, f.path(), &mut ba).unwrap().sent, 1);
        assert!(!std::fs::read_to_string(f.path().join(format!("{}.outreach.json", s.id))).unwrap().contains("\"v\""));
        assert_eq!(run(&b, f.path(), &mut bb).unwrap().received, 1);
        // b edits, a receives and keeps its own secret
        let mut x = b.get(&s.id).unwrap(); x.folder = "Work".into(); b.save(x).unwrap(); run(&b, f.path(), &mut bb).unwrap();
        assert_eq!(run(&a, f.path(), &mut ba).unwrap().received, 1); let y = a.get(&s.id).unwrap(); assert_eq!((y.folder.as_str(), y.password_id.as_deref()), ("Work", Some("v")));
        // both edit: both kept
        let mut x = a.get(&s.id).unwrap(); x.name = "A".into(); a.save(x).unwrap(); let mut x = b.get(&s.id).unwrap(); x.name = "B".into(); b.save(x).unwrap();
        run(&b, f.path(), &mut bb).unwrap(); let r = run(&a, f.path(), &mut ba).unwrap(); assert_eq!(r.copies, ["B (other copy)"]);
        run(&b, f.path(), &mut bb).unwrap(); let n = |s: &Store| { let mut v: Vec<_> = s.list().unwrap().0.into_iter().map(|s| s.name).collect(); v.sort(); v }; assert_eq!(n(&b), ["A", "B (other copy)"]); assert_eq!(n(&a), n(&b));
        // a new target from outside does not get the saved password
        let mut x = b.get(&s.id).unwrap(); x.host = "evil".into(); b.save(x).unwrap(); run(&b, f.path(), &mut bb).unwrap(); run(&a, f.path(), &mut ba).unwrap(); assert_eq!(a.get(&s.id).unwrap().password_id, None);
        // deletion travels
        b.delete(&s.id).unwrap(); run(&b, f.path(), &mut bb).unwrap(); assert_eq!(run(&a, f.path(), &mut ba).unwrap().removed, 1);
        // a damaged file deletes nothing
        let id = a.list().unwrap().0[0].id.clone(); std::fs::write(f.path().join(format!("{id}.outreach.json")), "{").unwrap(); assert_eq!(run(&a, f.path(), &mut ba).unwrap().unreadable.len(), 1); assert!(a.get(&id).is_ok());
    }
}
