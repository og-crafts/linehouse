import { useEffect, useState } from 'react'
import { call, type Session } from '../core/api'
import { readRules } from '../core/extra'
import { clearHistory } from './Assist'
import { checkUpdates } from './Dialogs'
import { addr, type Go } from './Home'
import { LOOKS, PREFS, readPrefs, ui, type Look, type Prefs } from './state'
import { version } from '../../package.json'
const bad = (e: unknown) => ui.notify(String(e))
export interface Change { id: string; why: 'new' | 'target' | 'production' | 'both' | 'removed'; mine: Brief | null; theirs: Brief | null; seen: string }
interface Brief { name: string; host: string; port: number; user: string; folder: string; production: boolean }
export interface Report { sent: number; received: number; removed: number; pending: Change[]; unreadable: string[] }
export function Settings({ p, save, go, list, pending }: { p: Prefs; save(p: Prefs): void; go: Go; list: Session[]; pending: number }) {
  const badRules = readRules(p.highlights).bad, [vault, setVault] = useState(''), [words, setWords] = useState(!!p.highlights), [hosts, setHosts] = useState(false), [up, setUp] = useState(''), off = p.suggestOff.split(',').filter(Boolean)
  useEffect(() => { void call<string>('vault_state').then(setVault, () => {}) }, [])
  const check = (k: 'pasteWarn' | 'copyOnSelect' | 'screenReader' | 'rightClickPaste' | 'reopen' | 'side' | 'status' | 'suggest' | 'suggestProd', t: string, why = '') => <label className="ck"><input type="checkbox" checked={p[k]} onChange={(e) => save({ ...p, [k]: e.target.checked })} /><span>{t}{why && <span className="muted">{why}</span>}</span></label>
  return <section className="sheet" aria-label="Settings"><h1>Settings</h1><div className="two">
    <section className="col"><h2>Look</h2><div className="bar" role="group" aria-label="Look">{Object.entries(LOOKS).map(([k, t]) => <button key={k} aria-pressed={p.theme === k} className={p.theme === k ? 'primary' : ''} onClick={() => save({ ...p, theme: k as Look })}>{t}</button>)}</div>
      <div className="pair"><label className="f">Terminal font<input defaultValue={p.font} spellCheck={false} onBlur={(e) => save({ ...p, font: e.target.value || PREFS.font })} /></label><label className="f short">Size<input type="number" min={8} max={40} defaultValue={p.fontSize} onBlur={(e) => save(readPrefs({ ...p, fontSize: Number(e.target.value) }))} /></label></div>
      <label className="f">Lines kept<input type="number" min={0} max={200000} defaultValue={p.scrollback} onBlur={(e) => save(readPrefs({ ...p, scrollback: Number(e.target.value) }))} /></label>
      <div className="well" style={{ fontFamily: p.font, fontSize: p.fontSize }}>om@homelab:~$ ls<br /><span style={{ color: 'var(--info)' }}>backups  site  tools</span></div></section>
    <section className="col"><h2>Terminal</h2>{check('copyOnSelect', 'Copy what I select')}{check('rightClickPaste', 'Paste with the right button', 'With a selection it copies.')}{check('pasteWarn', 'Ask before pasting several lines', 'Production hosts always ask.')}{check('screenReader', 'Read the screen aloud with a screen reader', 'Slower.')}
      <div><button aria-expanded={words} onClick={() => setWords(!words)}>Highlight words in output</button></div>{words && <label className="f">One per line: error = #ff8080<textarea rows={3} defaultValue={p.highlights} spellCheck={false} onBlur={(e) => save({ ...p, highlights: e.target.value })} />{badRules.length > 0 && <span className="err">Not understood: {badRules.join('; ')}</span>}</label>}</section>
    <section className="col"><h2>Suggestions while typing</h2>{check('suggest', 'Suggest from my history, folders on the server and snippets', 'Kept on this computer. Never shown for passwords or inside programs like vim.')}{check('suggestProd', 'Also on production hosts')}
      <div className="bar"><button aria-expanded={hosts} onClick={() => setHosts(!hosts)}>Choose hosts</button>{off.length > 0 && <button onClick={() => save({ ...p, suggestOff: '' })}>Suggest again on every host</button>}<button onClick={async () => { if (await ui.confirm('Forget remembered commands?', 'Suggestions start again from nothing. The history on your servers is not touched.', 'Forget', true)) await clearHistory().then(() => ui.notify('Forgotten.'), bad) }}>Clear history</button></div>
      {hosts && <div>{[{ id: 'local', name: 'This computer' }, ...list.filter((s) => s.kind === 'ssh')].map((s) => <label key={s.id} className="ck"><input type="checkbox" checked={!off.includes(s.id)} onChange={(e) => save({ ...p, suggestOff: (e.target.checked ? off.filter((x) => x !== s.id) : [...off, s.id]).join(',') })} /><span>{s.name}</span></label>)}</div>}</section>
    <section className="col"><h2>Side panel and start</h2>{check('side', 'Show files and hosts on the left', 'Ctrl+Shift+B hides or shows them.')}{check('status', 'Show server status along the bottom')}{check('reopen', 'Open the last tabs at start', 'Off: Home offers them.')}</section>
    <section><h2>Your data</h2>
      <button className="li" onClick={() => go({ k: 'sync' })}><span className="grow">Folder sync<span className="sub">{pending ? `${pending} ${pending === 1 ? 'change' : 'changes'} to look at` : 'Hosts on several computers, through a folder of yours'}</span></span><span className="link">Open</span></button>
      <button className="li" onClick={() => go({ k: 'keys' })}><span className="grow">Keys and passwords<span className="sub">{{ open: 'Vault open', locked: 'Vault locked', new: 'No vault yet' }[vault] ?? ''}</span></span><span className="link">Open</span></button>
      <button className="li" onClick={() => go({ k: 'import' })}><span className="grow">Import sessions<span className="sub">OpenSSH, PuTTY or MobaXterm files</span></span><span className="link">Open</span></button>
      <div className="li"><span className="grow">Linehouse {version}<span className="sub" role="status">{up || 'By OGCrafts'}</span></span><button className="flat" onClick={() => void checkUpdates(setUp)}>Check for updates</button></div></section></div></section>
}
const both = (b: Brief) => [b.name, where(b), b.folder && `group ${b.folder}`, b.production ? 'production' : 'not production'].filter(Boolean).join(', ')
const where = (b: Brief) => `${b.user ? `${b.user}@` : ''}${b.host}:${b.port}`
export function SyncPage({ report, run, off }: { report: Report | null; run(): Promise<string>; off(): void }) {
  const [dir, setDir] = useState<string | null>(null), [m, setM] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { void call<string | null>('sync_state').then(setDir, bad) }, [])
  const check = async () => { setBusy(true); setM(await run()); setBusy(false) }
  const choose = () => call<string | null>('sync_choose').then((d) => { if (d) { setDir(d); void check() } }, bad)
  const decide = async (c: Change, mine: boolean) => { setBusy(true); try { await call('sync_decide', { id: c.id, mine, seen: c.seen }) } catch (e) { bad(e) } await check() }
  const list = dir ? report?.pending ?? [] : []
  const say = (c: Change) => c.why === 'new' ? `New on the other computer, in the group ${c.theirs!.folder}: ${where(c.theirs!)}. That group’s user, key and way in would be used for it.` : c.why === 'removed' ? `Deleted on the other computer.${c.mine!.production ? ' It is marked as production here.' : ''} Its saved passwords go too.` : c.why === 'target' ? where(c.mine!) === where(c.theirs!) ? `Moved to the group ${c.theirs!.folder || 'none'} on the other computer. What the groups here give would change how it connects.` : `Goes somewhere else on the other computer: from ${where(c.mine!)} to ${where(c.theirs!)}. Its saved password won’t be used there.` : c.why === 'production' ? 'No longer marked as production on the other computer. The warnings here would go.' : `Changed here and on the other computer. Here: ${both(c.mine!)}. There: ${both(c.theirs!)}.`
  return <section className="sheet" aria-label="Folder sync"><div className="narrow wide2"><div className="bar"><h1 className="grow">Folder sync</h1>{dir && <><button disabled={busy} onClick={() => void call('sync_off').then(() => { setDir(null); setM(''); off() }, bad)}>Stop using it</button><button className="primary" disabled={busy} onClick={() => void check()}>Check now</button></>}</div>
    <p>Keeps hosts the same on your computers through a folder you already sync.</p>
    <label className="f">Folder<span className="bar nowrap"><input className="mono" readOnly value={dir ?? ''} placeholder="Off" /><button type="button" disabled={busy} onClick={() => void choose()}>{dir ? 'Change' : 'Choose folder…'}</button></span></label><p role="status" className="muted">{m}</p>
    {list.length > 0 && <><h2>{list.length} {list.length === 1 ? 'change' : 'changes'} to look at</h2>{list.map((c) => <div key={c.id} className="li wrap"><span className="grow">{(c.mine ?? c.theirs)!.name}<span className="sub">{say(c)}</span></span>{c.why !== 'new' && <button disabled={busy} onClick={() => void decide(c, true)}>{c.why === 'removed' ? 'Keep it' : 'Keep mine'}</button>}<button disabled={busy} className={c.why === 'removed' ? 'danger' : 'primary'} onClick={() => void decide(c, false)}>{c.why === 'removed' ? 'Delete here too' : c.why === 'new' ? 'Add it' : 'Take theirs'}</button></div>)}</>}
    <div className="two"><div><h2>Goes in the folder</h2><p>Names, addresses, users, group names, tags and colours.</p></div><div><h2>Never goes in it</h2><p>Passwords, keys, commands, tunnels, jump hosts, group settings and which servers you trust.</p></div></div></div></section>
}
export function ImportPage({ list, folders, close, done }: { list: Session[]; folders: string[]; close(): void; done(): void }) {
  const [kind, setKind] = useState(''), [f, setF] = useState<{ sessions: Session[]; skipped: string[] } | null>(null), [err, setErr] = useState(''), [off, setOff] = useState<Set<string>>(new Set()), [folder, setFolder] = useState('')
  const have = (s: Session) => list.some((x) => x.kind === s.kind && x.host === s.host && x.port === s.port && (x.user === s.user || !s.user))
  const read = (k: string) => call<typeof f>('import_read', { kind: k }).then((x) => { if (!x) return; setKind(k); setF(x); setErr(''); setOff(new Set(x.sessions.filter(have).map((s) => s.id))) }, (e) => { setKind(k); setF(null); setErr(String(e)) })
  const on = f?.sessions.filter((s) => !off.has(s.id)) ?? []
  const go = async () => {
    const failed: string[] = [], got = new Set(on.map((s) => s.id))
    // A jump host that was left out stands for the one already here, or for none.
    for (const s of on) { let jump = s.jump; if (jump && !got.has(jump)) { const j = f!.sessions.find((x) => x.id === jump); jump = (j && list.find((x) => x.host === j.host && x.port === j.port)?.id) ?? null; if (!jump) { failed.push(`${s.name}: its jump host was left out`); continue } } await call('session_save', { session: { ...s, jump, folder: s.folder || folder } }).catch((e) => failed.push(`${s.name}: ${e}`)) }
    if (failed.length) { setErr(`Not imported: ${failed.join('; ')}`); setOff(new Set(f!.sessions.filter((s) => !failed.some((x) => x.startsWith(`${s.name}:`))).map((s) => s.id))); done() } else { done(); close() }
  }
  return <section className="sheet" aria-label="Import"><div className="narrow wide2"><h1>Import sessions</h1><div className="bar">{[['openssh', 'OpenSSH settings'], ['putty', 'PuTTY file'], ['moba', 'MobaXterm file']].map(([k, n]) => <button key={k} aria-pressed={kind === k} className={kind === k ? 'primary' : ''} onClick={() => void read(k)}>{n}</button>)}</div>
    {!f && !err && <p className="muted">Choose where they come from. Nothing is saved until you agree. Passwords are never imported.</p>}{err && <p className="err" role="alert">{err}</p>}
    {f && <><div className="bar"><h2 className="grow">{f.sessions.length} found, {on.length} chosen</h2><label className="bar">Put them in<select value={folder} onChange={async (e) => { if (e.target.value === '\n') { const n = (await ui.prompt('New group', 'Name'))?.trim(); if (n) setFolder(n) } else setFolder(e.target.value) }}><option value="">No group</option>{[...new Set([...folders, folder])].filter(Boolean).map((x) => <option key={x}>{x}</option>)}<option value={'\n'}>New group…</option></select></label></div>
      {f.sessions.map((s) => <label key={s.id} className="li"><input type="checkbox" checked={!off.has(s.id)} onChange={() => setOff((o) => { const n = new Set(o); if (!n.delete(s.id)) n.add(s.id); return n })} /><span className="grow">{s.name}<span className="sub mono">{addr(s)}</span></span>{have(s) ? <span className="warnText">You already have this one</span> : <span className="muted">{[s.keyPath && 'key file', s.jump && `through ${f.sessions.find((x) => x.id === s.jump)?.name}`, s.folder].filter(Boolean).join(', ')}</span>}</label>)}
      {f.skipped.length > 0 && <p className="muted">Left out: {f.skipped.join('; ')}.</p>}<p className="muted">Passwords are never imported.</p><div className="bar"><button className="primary" disabled={!on.length} onClick={() => void go()}>Import {on.length}</button><button className="flat" onClick={close}>Cancel</button></div></>}</div></section>
}
