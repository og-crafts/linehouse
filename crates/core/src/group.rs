//! What a group (a session's folder) gives every host in it. A host's own value wins. Groups stay on this computer:
//! they name keys and jump hosts, and the shared folder never carries those.
use crate::{err, model::{Kind, Session}, store::Store, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Group { pub color: String, pub production: bool, pub user: String, pub key_path: String, /// Session id of the host the others are reached through.
    pub jump: String, #[serde(flatten)] pub extra: serde_json::Map<String, serde_json::Value> }
pub type Groups = BTreeMap<String, Group>;
/// A host that says "no key" although its group has one.
pub const NO_KEY: &str = "-";

/// The session as it connects. `jump` "" means directly, also when the group has a jump host.
pub fn effective(s: &Session, all: &Groups) -> Session {
    let mut o = s.clone();
    if let Some(g) = all.get(&s.folder).filter(|_| !s.folder.is_empty()) {
        let ssh = s.kind == Kind::Ssh;
        o.production |= g.production;
        if o.color.is_empty() { o.color = g.color.clone(); }
        if ssh && o.user.is_empty() { o.user = g.user.clone(); }
        if ssh && o.key_path.is_empty() { o.key_path = g.key_path.clone(); }
        // The jump host itself is in the group too.
        if o.jump.is_none() && s.kind != Kind::Serial && s.kind != Kind::Local && !g.jump.is_empty() && g.jump != s.id { o.jump = Some(g.jump.clone()); }
    }
    if o.key_path == NO_KEY { o.key_path.clear(); }
    if o.jump.as_deref() == Some("") { o.jump = None; }
    o
}
fn check(name: &str) -> Result<&str> { let n = name.trim(); if n.is_empty() || n.len() > 200 || n.chars().any(char::is_control) { return err("Enter a name for the group."); } Ok(n) }
impl Store {
    /// An unreadable file is an error: without it a production group would lose its warning.
    pub fn groups(&self) -> Result<Groups> { Ok(match self.doc("groups")? { Some(v) => serde_json::from_value(v)?, None => Groups::new() }) }
    pub fn effective(&self, id: &str) -> Result<Session> { Ok(effective(&self.get(id)?, &self.groups()?)) }
    /// A host that cannot be read now would be left behind, without its group's warning.
    fn all_readable(&self) -> Result<()> { let n = self.list()?.1.len(); if n > 0 { return err(format!("{n} sessions cannot be read. Nothing was changed.")); } Ok(()) }
    /// Saves a group; with another name its hosts move along. `from` "" makes a new one.
    pub fn group_save(&self, from: &str, name: &str, g: Group) -> Result<()> {
        let name = check(name)?;
        let mut all = self.groups()?;
        let renamed = from != name;
        if renamed && !from.is_empty() { self.all_readable()?; }
        if renamed && (all.contains_key(name) || self.list()?.0.iter().any(|s| s.folder == name)) { return err("There is already a group with this name."); }
        // Under both names while the hosts move: none of them is without its group at any moment.
        all.insert(name.into(), g);
        self.set_doc("groups", &serde_json::to_value(&all)?)?;
        if renamed && !from.is_empty() {
            for mut s in self.list()?.0.into_iter().filter(|s| s.folder == from) { s.folder = name.into(); self.save(s)?; }
            all.remove(from); self.set_doc("groups", &serde_json::to_value(&all)?)?;
        }
        Ok(())
    }
    /// The group goes; its hosts stay and keep what it gave them, written into each.
    pub fn group_delete(&self, name: &str) -> Result<()> {
        self.all_readable()?;
        let mut all = self.groups()?;
        for s in self.list()?.0.into_iter().filter(|s| s.folder == name) {
            let mut e = effective(&s, &all);
            e.folder.clear(); self.save(e)?;
        }
        all.remove(name); self.set_doc("groups", &serde_json::to_value(&all)?)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn s(f: &str) -> Session { Session { host: "h".into(), folder: f.into(), ..Default::default() } }
    #[test]
    fn own_values_win() {
        let g: Groups = [("W".to_string(), Group { color: "#112233".into(), production: true, user: "deploy".into(), key_path: "~/.ssh/k".into(), jump: "j".into(), ..Default::default() })].into();
        let e = effective(&s("W"), &g);
        assert_eq!((e.user.as_str(), e.key_path.as_str(), e.jump.as_deref(), e.production, e.color.as_str()), ("deploy", "~/.ssh/k", Some("j"), true, "#112233"));
        let e = effective(&Session { user: "me".into(), key_path: "-".into(), jump: Some("".into()), color: "#000000".into(), ..s("W") }, &g);
        assert_eq!((e.user.as_str(), e.key_path.as_str(), e.jump.as_deref(), e.production, e.color.as_str()), ("me", "", None, true, "#000000"));
        assert_eq!(effective(&Session { id: "j".into(), ..s("W") }, &g).jump, None);
        assert_eq!(effective(&s("Other"), &g), s("Other")); assert!(!effective(&s(""), &g).production);
        // a key or user for SSH is nothing for a remote desktop
        let e = effective(&Session { kind: Kind::Rdp, ..s("W") }, &g); assert_eq!((e.user.as_str(), e.key_path.as_str(), e.jump.as_deref()), ("", "", Some("j")));
    }
    #[test]
    fn rename_and_delete_keep_hosts_working() {
        let d = tempfile::tempdir().unwrap(); let st = Store::open(d.path()).unwrap();
        let x = st.save(s("A")).unwrap(); st.save(s("C")).unwrap();
        let g = Group { user: "u".into(), production: true, ..Default::default() };
        st.group_save("", "B", g.clone()).unwrap();
        assert!(st.group_save("A", "C", g.clone()).is_err() && st.group_save("A", "B", g.clone()).is_err() && st.group_save("", " ", g.clone()).is_err());
        st.group_save("A", "D", g).unwrap();
        assert_eq!(st.get(&x.id).unwrap().folder, "D"); assert_eq!(st.get(&x.id).unwrap().user, ""); let e = st.effective(&x.id).unwrap(); assert!(e.production && e.user == "u");
        st.group_delete("D").unwrap(); let y = st.get(&x.id).unwrap(); assert!(y.production && y.user == "u" && y.folder.is_empty() && !st.groups().unwrap().contains_key("D"));
        std::fs::write(d.path().join("sessions/x.json"), "{").unwrap(); st.group_save("", "E", Group::default()).unwrap(); assert!(st.group_save("E", "F", Group::default()).is_err() && st.group_delete("E").is_err());
        std::fs::write(d.path().join("groups.json"), "{").unwrap(); assert!(st.effective(&x.id).is_err());
    }
}
