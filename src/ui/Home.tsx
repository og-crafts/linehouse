import { useEffect, useRef, useState } from 'react'
import { blank, call, type KeyFile, type Session } from '../core/api'
import type { Workspace } from '../core/extra'
import { blankGroup, follow, NO_KEY, own, type Group, type Groups } from '../core/groups'
import { lineOf } from '../core/host'
import { parseTarget } from '../core/text'
import { ready } from './Dialogs'
import { IconBtn } from './Workbench'
import { ui } from './state'
export type Page = { k: 'home' | 'files' | 'tunnels' | 'many' | 'keys' | 'spaces' | 'logs' | 'tools' | 'import' | 'settings' | 'sync' } | { k: 'session'; id: string; preset?: Partial<Session> } | { k: 'group'; name: string } | { k: 'edit'; session: string; path: string }
export const pageKey = (p: Page) => (p.k === 'session' ? `session:${p.id}` : p.k === 'group' ? `group:${p.name}` : p.k === 'edit' ? `edit:${p.session}:${p.path}` : p.k)
export type Go = (p: Page) => void
const bad = (e: unknown) => ui.notify(String(e))
export const addr = (s: Session) => (s.kind === 'ssh' ? `${s.user ? `${s.user}@` : ''}${s.host}${s.port === 22 ? '' : `:${s.port}`}` : s.kind === 'rdp' ? 'Remote desktop' : s.kind === 'vnc' ? 'VNC' : s.kind === 'serial' ? `Serial ${s.host}` : `${s.kind} ${s.host}:${s.port}`)
export function Home({ list, groups, openIds, kept, go, open, show, quick, local, last, reopen, spaces, openSpace }: { list: Session[]; groups: Groups; openIds: Map<string, number>; kept: Record<string, { name: string; windows: number }[]>; go: Go; open(s: Session): void; show(s: Session): void; quick(t: string): void; local(): void; last: number; reopen(): void; spaces: Workspace[]; openSpace(w: Workspace): void }) {
  const [t, setT] = useState(''), [found, setFound] = useState<number | null>(null)
  useEffect(() => { if (!list.length) void call<{ sessions: unknown[] } | null>('import_read', { kind: 'openssh' }).then((r) => setFound(r?.sessions.length ?? null), () => {}) }, [list.length])
  if (!list.length && !Object.keys(groups).length) return <section className="sheet first" aria-label="Home"><div className="col">
    <h1>Connect to your first server</h1>
    <form className="bar" onSubmit={(e) => { e.preventDefault(); if (parseTarget(t)) quick(t); else ui.notify('Type user@host, such as om@10.0.4.10.') }}><input className="grow" aria-label="Server" placeholder="user@host" spellCheck={false} value={t} onChange={(e) => setT(e.target.value)} /><button className="primary">Connect</button></form>
    <div>
      <button className="li" onClick={() => go({ k: 'import' })}><span className="grow">Bring in the servers you already have<span className="sub">{found ? `${found} found in your OpenSSH settings. ` : ''}OpenSSH settings, PuTTY and MobaXterm files work.</span></span><span className="link">Import</span></button>
      <button className="li" onClick={() => go({ k: 'sync' })}><span className="grow">Use a folder you already sync<span className="sub">Hosts from another computer. Passwords never go in it.</span></span><span className="link">Choose folder</span></button>
      <button className="li" onClick={local}><span className="grow">Open a terminal on this computer<span className="sub">No server needed</span></span><span className="link">Open</span></button>
      <button className="li" onClick={() => go({ k: 'session', id: '' })}><span className="grow">Set up a session in full<span className="sub">Remote desktop, VNC, serial, jump hosts and more</span></span><span className="link">New session</span></button>
    </div>
    <p className="muted">Linehouse sends nothing about you or your servers to anyone.</p></div></section>
  const names = [...new Set([...list.map((s) => s.folder), ...Object.keys(groups)])].sort((a, b) => Number(!!a) - Number(!!b) || a.localeCompare(b))
  const state = (s: Session) => { const n = openIds.get(s.id); return n ? (n > 1 ? `Open, ${n} terminals` : 'Open') : kept[s.id]?.length ? `Work kept: ${kept[s.id].map((x) => x.name).join(', ')}` : s.jump ? `Goes through ${list.find((x) => x.id === s.jump)?.name ?? 'a deleted host'}` : '' }
  return <section className="sheet home" aria-label="Home">
    <div className="homeMain">{names.map((f) => { const l = list.filter((s) => s.folder === f), g = groups[f], c = l[0] ? lineOf(l[0]) : g ? lineOf({ production: g.production, color: g.color, folder: f }) : 'var(--muted)'
      return <section key={f} className="line"><div className="bar">{f ? <h2 style={{ color: c }}>{f}</h2> : <h2>Hosts</h2>}<span className="muted grow">{[g?.production && 'Production', g?.keyPath && `signs in with ${g.keyPath.split(/[\\/]/).pop()}`].filter(Boolean).join(', ')}</span>{f && <button className="flat" aria-label={`Edit group ${f}`} onClick={() => go({ k: 'group', name: f })}>Edit group</button>}</div>
        {l.map((s, i) => { const k = lineOf(s), on = openIds.has(s.id); return <div key={s.id} className="hrow">
          <span aria-hidden className="track" style={{ background: k, top: i ? 0 : '50%', bottom: i === l.length - 1 ? '50%' : 0 }} /><span aria-hidden className="stop" style={{ borderColor: k, background: on ? k : 'var(--surface)' }} />
          <strong>{s.name}{s.production && <span className="tag">production</span>}</strong><span className="muted mono grow">{addr(s)}</span><span className="hst">{state(s)}</span>
          <IconBtn n="rename" label={`Change ${s.name}`} onClick={() => go({ k: 'session', id: s.id })} /><button aria-label={`${on ? 'Show' : kept[s.id]?.length ? 'Reopen' : 'Connect'} ${s.name}`} onClick={() => (on ? show(s) : open(s))}>{on ? 'Show' : kept[s.id]?.length ? 'Reopen' : 'Connect'}</button></div> })}</section> })}
      <div className="bar"><button className="primary" onClick={() => go({ k: 'session', id: '' })}>Add a host</button><button onClick={() => go({ k: 'group', name: '' })}>New group</button><button onClick={local}>Local terminal</button><button onClick={() => go({ k: 'import' })}>Import</button></div></div>
    <aside className="homeSide">{(last > 0 || Object.keys(kept).some((k) => kept[k].length)) && <><h2>Pick up where you left off</h2>
      {last > 0 && <button className="li" onClick={reopen}><span className="grow">Reopen last time’s tabs ({last})</span></button>}
      {list.filter((s) => kept[s.id]?.length && !openIds.has(s.id)).map((s) => <button key={s.id} className="li" onClick={() => open(s)}><span className="grow">{s.name}, tmux {kept[s.id].map((x) => `“${x.name}”`).join(', ')}<span className="sub">Left running when last connected</span></span></button>)}</>}
      {spaces.length > 0 && <><h2>Workspaces</h2>{spaces.map((w) => <button key={w.id} className="li" onClick={() => openSpace(w)}><span className="grow">{w.name}<span className="sub">{w.tabs.length} {w.tabs.length === 1 ? 'tab' : 'tabs'}{w.tunnels.length ? `, ${w.tunnels.length} ${w.tunnels.length === 1 ? 'tunnel' : 'tunnels'}` : ''}</span></span></button>)}</>}</aside>
  </section>
}
const KINDS: [Session['kind'], string, number][] = [['ssh', 'SSH', 22], ['rdp', 'Remote desktop', 3389], ['vnc', 'VNC', 5900], ['telnet', 'Telnet', 23], ['serial', 'Serial', 0], ['rlogin', 'Rlogin', 513], ['raw', 'Raw TCP', 23]]
export function SessionPage({ start, preset, raw, groups, done, close }: { start: Session | null; preset?: Partial<Session>; raw: Session[]; groups: Groups; done(s: Session, connect: boolean): void; close(): void }) {
  const [s, set] = useState<Session>(start ?? { ...blank(), ...preset }), first = useRef(s), [err, setErr] = useState(''), [pw, setPw] = useState(''), [pp, setPp] = useState(''), [keys, setKeys] = useState<KeyFile[]>([]), [ports, setPorts] = useState<string[]>([]), [newGroup, setNewGroup] = useState(false)
  const p = (x: Partial<Session>) => set((o) => ({ ...o, ...x })), g = s.folder ? groups[s.folder] : undefined, ssh = s.kind === 'ssh'
  const loadKeys = () => void call<KeyFile[]>('key_list').then(setKeys).catch(() => {})
  useEffect(loadKeys, []); useEffect(() => { if (s.kind === 'serial') void call<string[]>('serial_ports').then(setPorts).catch(() => {}) }, [s.kind])
  const text = (label: string, k: 'name' | 'host' | 'user' | 'startCommand' | 'tmuxSession' | 'proxy' | 'serial', ph = '') => <label className="f">{label}<input value={s[k]} placeholder={ph} spellCheck={false} onChange={(e) => p({ [k]: e.target.value })} /></label>
  const tick = (k: 'useAgent' | 'agentForward' | 'x11' | 'compress' | 'viewOnly' | 'rdpAllowTls' | 'log' | 'production', t: string, why = '') => <label className="ck"><input type="checkbox" checked={s[k]} onChange={(e) => p({ [k]: e.target.checked })} /><span>{t}{why && <span className="muted">{why}</span>}</span></label>
  const folders = [...new Set([...raw.map((x) => x.folder), ...Object.keys(groups)])].filter(Boolean).sort()
  const save = async (connect: boolean) => {
    try {
      // Only what was changed here: a group renamed or a secret saved meanwhile stays.
      const now = raw.find((y) => y.id === s.id), mine = now ? { ...now, ...Object.fromEntries(Object.entries(s).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(first.current[k as keyof Session]))) } as Session : s
      const x = await call<Session>('session_save', { session: { ...mine, folder: mine.folder.trim(), tags: mine.tags.filter(Boolean) } }); first.current = x; set(x)
      for (const [v, passphrase] of [[pw, false], [pp, true]] as const) if (v) { if (!(await ready())) return setErr('Saved, without the password: the vault was not opened.'); await call('session_secret', { id: x.id, passphrase, value: v }) }
      done(x, connect)
    } catch (e) { setErr(String(e)) }
  }
  const file = (k: string) => k.split(/[\\/]/).pop(), known = keys.some((k) => k.path === s.keyPath)
  const gave = [g?.user && ssh && `the user ${g.user}`, g?.keyPath && ssh && `the key ${file(g.keyPath)}`, g?.jump && g.jump !== s.id && `the way through ${raw.find((x) => x.id === g.jump)?.name ?? 'a deleted host'}`, g?.production && 'the production warning'].filter(Boolean)
  const plain = (['telnet', 'rlogin', 'raw', 'vnc'] as string[]).includes(s.kind)
  return <section className="sheet" aria-label={start ? `Edit ${start.name}` : 'New session'}><form className="col wideForm" onSubmit={(e) => { e.preventDefault(); void save(true) }}>
    <h1>{start ? `Edit ${start.name}` : 'New session'}</h1>
    <div className="bar" role="group" aria-label="Kind">{KINDS.map(([k, n, port]) => <button key={k} type="button" aria-pressed={s.kind === k} className={s.kind === k ? 'primary' : ''} onClick={() => p({ kind: k, port: port && KINDS.some((x) => x[2] === s.port) ? port : s.port })}>{n}</button>)}</div>
    <div className="two"><div className="col">
      {s.kind === 'serial' ? <><label className="f">Serial port<input list="ports" value={s.host} placeholder="COM3 or /dev/ttyUSB0" spellCheck={false} onChange={(e) => p({ host: e.target.value })} /><datalist id="ports">{ports.map((x) => <option key={x} value={x} />)}</datalist></label><label className="f">Speed<input type="number" min={50} value={s.baud} onChange={(e) => p({ baud: Number(e.target.value) })} /></label>{text('Format (add x or h for flow control)', 'serial', '8N1')}</>
        : <>{text('Host', 'host', 'server.example')}<div className="pair">{(ssh || s.kind === 'rlogin' || s.kind === 'rdp') && text('User', 'user', s.kind === 'rdp' ? 'DOMAIN\\name or name' : ssh && g?.user ? `${g.user} (from ${s.folder})` : '')}<label className="f short">Port<input type="number" min={1} max={65535} value={s.port} onChange={(e) => p({ port: Number(e.target.value) })} /></label></div></>}
      {text('Name', 'name', 'Same as the host')}
      {newGroup ? <label className="f">Group<input autoFocus value={s.folder} placeholder="Name of the new group" onChange={(e) => p({ folder: e.target.value })} /></label> : <label className="f">Group<select value={s.folder} onChange={(e) => { if (g?.production && !groups[e.target.value]?.production && !s.production) { p({ production: true }); ui.notify('Kept as a production machine. You can change that here.') } if (e.target.value === '\n') { setNewGroup(true); p({ folder: '' }) } else p({ folder: e.target.value }) }}><option value="">None</option>{folders.map((f) => <option key={f}>{f}</option>)}<option value={'\n'}>New group…</option></select></label>}
      <label className="f">Tags<input value={s.tags.join(' ')} onChange={(e) => p({ tags: e.target.value.split(' ') })} /></label>
    </div><div className="col">
      {g && gave.length > 0 && <div className="from" style={{ borderColor: lineOf({ production: g.production, color: g.color, folder: s.folder }) }}><h3>From the {s.folder} group</h3><p>This host gets {gave.join(', ')}. You can change any of it here for this host only.</p></div>}
      {ssh && <><label className="f">Sign in with<select value={s.keyPath} onChange={async (e) => { if (e.target.value !== '\n') return p({ keyPath: e.target.value }); try { const k = await call<string | null>('key_add'); if (k) { loadKeys(); p({ keyPath: k }) } } catch (x) { bad(x) } }}>
        <option value="">{g?.keyPath ? `${file(g.keyPath)} (from ${s.folder})` : 'SSH agent or password'}</option>{keys.map((k) => <option key={k.path} value={k.path}>{k.name}</option>)}{s.keyPath && s.keyPath !== NO_KEY && !known && <option value={s.keyPath}>{s.keyPath}</option>}{g?.keyPath && <option value={NO_KEY}>No key file</option>}<option value={'\n'}>Another key file…</option></select></label>
        {((s.keyPath && s.keyPath !== NO_KEY) || (!s.keyPath && g?.keyPath)) && <label className="f">Key passphrase<input type="password" autoComplete="off" value={pp} placeholder={s.passphraseId ? 'Saved. Type to replace.' : 'Not saved: asked when needed'} onChange={(e) => setPp(e.target.value)} /></label>}</>}
      {(ssh || s.kind === 'rdp') && <label className="f">Password<input type="password" autoComplete="off" value={pw} placeholder={s.passwordId ? 'Saved. Type to replace.' : 'Not saved: asked when needed'} onChange={(e) => setPw(e.target.value)} /></label>}
      {ssh && <label className="ck"><input type="checkbox" checked={s.tmux !== 'off'} onChange={(e) => p({ tmux: e.target.checked ? 'auto' : 'off' })} /><span>Keep my work running on the server<span className="muted">Uses tmux 3.2 or newer when the server has it.</span></span></label>}
      {g?.production ? <p className="muted">Production: set by the group.</p> : tick('production', 'This is a production machine', 'Marks it red. Asks before pasting or running on many.')}
      {(s.kind === 'vnc' || s.kind === 'rdp') && tick('viewOnly', 'Look only')}{s.kind === 'rdp' && tick('rdpAllowTls', 'Allow servers without network level authentication', 'The server is then not verified; use a jump host.')}
      {plain && <p className="err">This kind is not encrypted. Use a jump host so it travels inside SSH, or keep it on a network you trust.</p>}
      <details className="more"><summary>More: {ssh ? 'jump host, start command, tmux, logging' : 'jump host, logging, colour'}</summary><div className="col">
        {s.kind !== 'serial' && <><label className="f">Reach it through<select value={s.jump ?? '\n'} onChange={(e) => p({ jump: e.target.value === '\n' ? null : e.target.value })}><option value={'\n'}>{g?.jump && g.jump !== s.id ? `${raw.find((x) => x.id === g.jump)?.name ?? 'A deleted host'} (from ${s.folder})` : 'Directly'}</option>{g?.jump && g.jump !== s.id && <option value="">Directly</option>}{raw.filter((x) => x.id !== s.id && x.kind === 'ssh').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>{s.kind !== 'rdp' && text('Proxy', 'proxy', 'socks5://host:1080')}</>}
        {ssh && <>{s.tmux !== 'off' && <><label className="f">When the server has tmux<select value={s.tmux} onChange={(e) => p({ tmux: e.target.value as Session['tmux'] })}><option value="auto">Ask which work to open</option><option value="always">Always open this session</option></select></label>{text('tmux session', 'tmuxSession')}</>}{text('Command after sign-in', 'startCommand')}
          <label className="f">Environment (NAME=value, one per line; the server must allow them)<textarea rows={2} defaultValue={Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join('\n')} onChange={(e) => p({ env: Object.fromEntries(e.target.value.split('\n').map((l) => /^([A-Za-z_]\w*)=(.*)$/.exec(l.trim())).filter((m) => m !== null).map((m) => [m[1], m[2]])) })} /></label>
          {tick('useAgent', 'Use keys from the SSH agent')}{tick('agentForward', 'Let this server use my SSH agent', 'Only for servers you fully trust.')}{tick('x11', 'Show graphical programs from this server', 'It can then see and control other windows on that display.')}{tick('compress', 'Compress (slow links)')}</>}
        {s.kind !== 'vnc' && s.kind !== 'rdp' && tick('log', 'Keep a log of what is shown')}
        <label className="ck"><input type="checkbox" checked={!!s.color} onChange={(e) => p({ color: e.target.checked ? '#4cc38a' : '' })} /><span>Own line colour</span>{s.color && <input type="color" aria-label="Line colour" value={s.color} onChange={(e) => p({ color: e.target.value })} />}</label></div></details>
      {(s.passwordId || s.passphraseId) && <div><button type="button" onClick={async () => { try { for (const passphrase of [false, true]) if (passphrase ? s.passphraseId : s.passwordId) { const x = await call<Session>('session_secret', { id: s.id, passphrase, value: null }); p({ passwordId: x.passwordId, passphraseId: x.passphraseId }) } } catch (e) { setErr(String(e)) } }}>Forget saved secrets</button></div>}
    </div></div>
    {err && <p className="err" role="alert">{err}</p>}
    <div className="bar"><button className="primary">Save and connect</button><button type="button" onClick={() => void save(false)}>Save only</button><button type="button" className="flat" onClick={close}>Cancel</button></div>
  </form></section>
}
const COLORS: [string, string][] = [['', 'Automatic'], ['#4cc38a', 'Green'], ['#6aa8f0', 'Blue'], ['#e2a336', 'Amber'], ['#b59cff', 'Violet'], ['#f0686c', 'Red']]
export function GroupPage({ name, raw, groups, done, go, reload }: { name: string; raw: Session[]; groups: Groups; done(now: string | null): void; go: Go; reload(): void }) {
  const [n, setN] = useState(name), [g, setG] = useState<Group>({ ...blankGroup(), ...groups[name] }), [keys, setKeys] = useState<KeyFile[]>([]), [err, setErr] = useState('')
  useEffect(() => { void call<KeyFile[]>('key_list').then(setKeys).catch(() => {}) }, [])
  const p = (x: Partial<Group>) => setG({ ...g, ...x }), hosts = name ? raw.filter((s) => s.folder === name) : []
  const save = () => call('group_save', { from: name, name: n, group: g }).then(() => done(n.trim()), (e) => setErr(String(e)))
  const c = lineOf({ production: g.production, color: g.color, folder: n })
  return <section className="sheet" aria-label={name ? `Group ${name}` : 'New group'}>
    <div className="bar"><span aria-hidden className="stripe" style={{ background: c }} /><h1 className="grow">{name || 'New group'}</h1>{name && <button className="danger" onClick={async () => { if (await ui.confirm(`Delete the group ${name}?`, hosts.length ? `Its ${hosts.length} hosts stay. What the group gave them (user, key, way in, production) is written into each.` : 'It has no hosts.', 'Delete group', true)) await call('group_delete', { name }).then(() => done(null), bad) }}>Delete group</button>}<button className="primary" onClick={() => void save()}>Save</button></div>
    {err && <p className="err" role="alert">{err}</p>}
    <div className="two"><form className="col" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <label className="f">Name<input value={n} onChange={(e) => setN(e.target.value)} /></label>
      <div className="f">Line colour<div className="bar" role="group" aria-label="Line colour">{COLORS.map(([v, t]) => <button key={t} type="button" disabled={g.production} aria-pressed={g.color === v} className={g.color === v ? 'primary' : ''} onClick={() => p({ color: v })}>{v && <span aria-hidden className="dot" style={{ background: v }} />} {t}</button>)}</div></div>
      <label className="ck"><input type="checkbox" checked={g.production} onChange={(e) => p({ production: e.target.checked })} /><span>Production machines<span className="muted">Always red, with a warning before pasting or running on many.</span></span></label>
      <h2>Used by every host here</h2>
      <label className="f">User<input value={g.user} spellCheck={false} placeholder="Each host its own" onChange={(e) => p({ user: e.target.value })} /></label>
      <label className="f">Sign in with<select value={g.keyPath} onChange={(e) => p({ keyPath: e.target.value })}><option value="">Each host its own</option>{keys.map((k) => <option key={k.path} value={k.path}>{k.name}</option>)}{g.keyPath && !keys.some((k) => k.path === g.keyPath) && <option value={g.keyPath}>{g.keyPath}</option>}</select></label>
      <label className="f">Reach them through<select value={g.jump} onChange={(e) => p({ jump: e.target.value })}><option value="">Directly</option>{raw.filter((s) => s.kind === 'ssh').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <p className="muted">A host’s own setting always wins. Group settings stay on this computer.</p>
    </form><div><h2>Hosts</h2>{!name && <p className="muted">Save the group first, then add hosts to it.</p>}
      {hosts.map((s) => { const o = own(s, groups[name]), what = { user: `user ${s.user}`, keyPath: s.keyPath === NO_KEY ? 'no key file' : `key ${s.keyPath.split(/[\\/]/).pop()}`, jump: s.jump === '' ? 'reached directly' : `goes through ${raw.find((x) => x.id === s.jump)?.name ?? 'a deleted host'}`, color: 'own colour' }
        return <div key={s.id} className="li"><span className="grow">{s.name}<span className="sub">{o.length ? `Own setting: ${o.map((k) => what[k]).join(', ')}` : 'Same as the group'}</span></span>{o.length > 0 && <button className="flat" aria-label={`Use the group’s settings for ${s.name}`} onClick={() => void call('session_save', { session: follow(s, groups[name]) }).then(reload, bad)}>Use the group’s</button>}<button className="flat" aria-label={`Edit ${s.name}`} onClick={() => go({ k: 'session', id: s.id })}>Edit</button></div> })}
      {name && <p><button onClick={() => go({ k: 'session', id: '', preset: { folder: name } })}>Add a host</button></p>}</div></div></section>
}
