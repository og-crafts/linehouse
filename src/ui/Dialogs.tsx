import { useEffect, useRef, useState } from 'react'
import { blank, call, type Ask, type Session } from '../core/api'
import { ui } from './state'
import { version } from '../../package.json'
import changelog from '../../changelog.json'
export function Modal({ title, onClose, children, wide }: { title: string; onClose(): void; children: React.ReactNode; wide?: boolean }) {
  const r = useRef<HTMLDialogElement>(null)
  useEffect(() => { r.current?.showModal?.() }, [])
  return <dialog ref={r} className={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }}><h2>{title}</h2>{children}</dialog>
}
export type Box = { t: 'confirm'; title: string; detail: string; ok: string; danger?: boolean; done(v: boolean): void } | { t: 'prompt'; title: string; label: string; value: string; hidden?: boolean; done(v: string | null): void }
export function BoxView({ b }: { b: Box }) {
  const [v, setV] = useState(b.t === 'prompt' ? b.value : '')
  if (b.t === 'confirm') return <Modal title={b.title} onClose={() => b.done(false)}><pre className="detail">{b.detail}</pre><div className="end"><button autoFocus onClick={() => b.done(false)}>Cancel</button><button className={b.danger ? 'danger' : 'primary'} onClick={() => b.done(true)}>{b.ok}</button></div></Modal>
  return <Modal title={b.title} onClose={() => b.done(null)}><form onSubmit={(e) => { e.preventDefault(); b.done(v) }}><label>{b.label}<input autoFocus type={b.hidden ? 'password' : 'text'} value={v} onChange={(e) => setV(e.target.value)} /></label><div className="end"><button type="button" onClick={() => b.done(null)}>Cancel</button><button className="primary">OK</button></div></form></Modal>
}
export function AskView({ a, done }: { a: Ask; done(): void }) {
  const [v, setV] = useState('')
  const reply = (yes: boolean) => { void call('answer', { id: a.id, yes, value: yes ? v : null }); setV(''); done() }
  if (a.t === 'host') return <Modal title={`First connection to ${a.host}`} onClose={() => reply(false)}><p>Check that this fingerprint matches the server’s. If you did not expect a new server, cancel.</p><p className="mono fp">{a.kind}<br />{a.fingerprint}</p><p className="muted">{a.host}, port {a.port}</p><div className="end"><button autoFocus onClick={() => reply(false)}>Cancel</button><button className="primary" onClick={() => reply(true)}>Trust and connect</button></div></Modal>
  return <Modal title={a.title} onClose={() => reply(false)}><form onSubmit={(e) => { e.preventDefault(); reply(true) }}><label>{a.prompt}<input autoFocus type={a.echo ? 'text' : 'password'} value={v} autoComplete="off" onChange={(e) => setV(e.target.value)} /></label><div className="end"><button type="button" onClick={() => reply(false)}>Cancel</button><button className="primary">Continue</button></div></form></Modal>
}
const PORTS: Partial<Record<Session['kind'], number>> = { ssh: 22, telnet: 23, rlogin: 513, vnc: 5900, rdp: 3389 }
export function SessionForm({ start, all, onClose, onSaved }: { start: Session | null; all: Session[]; onClose(): void; onSaved(): void }) {
  const [s, set] = useState<Session>(start ?? blank()), [err, setErr] = useState(''), [pw, setPw] = useState(''), [pp, setPp] = useState('')
  const p = (x: Partial<Session>) => set({ ...s, ...x })
  const text = (label: string, k: 'name' | 'folder' | 'host' | 'user' | 'keyPath' | 'startCommand' | 'tmuxSession' | 'proxy' | 'serial', ph = '') => <label>{label}<input value={s[k]} placeholder={ph} spellCheck={false} onChange={(e) => p({ [k]: e.target.value })} /></label>
  const [ports, setPorts] = useState<string[]>([])
  useEffect(() => { if (s.kind === 'serial') void call<string[]>('serial_ports').then(setPorts).catch(() => {}) }, [s.kind])
  const tick = (k: 'useAgent' | 'agentForward' | 'x11' | 'compress' | 'viewOnly' | 'rdpAllowTls' | 'log' | 'production', t: string) => <label><input type="checkbox" checked={s[k]} onChange={(e) => p({ [k]: e.target.checked })} /> {t}</label>
  const save = async () => {
    try {
      const x = await call<Session>('session_save', { session: s }); set(x)
      if (pw) { if (!(await ready())) return; await call('session_secret', { id: x.id, passphrase: false, value: pw }) }
      if (pp) { if (!(await ready())) return; await call('session_secret', { id: x.id, passphrase: true, value: pp }) }
      onSaved()
    } catch (e) { setErr(String(e)) }
  }
  return <Modal title={start?.id ? 'Edit session' : 'New session'} onClose={onClose} wide><form className="grid" onSubmit={(e) => { e.preventDefault(); void save() }}>
    <label>Kind<select value={s.kind} onChange={(e) => { const kind = e.target.value as Session['kind']; p({ kind, port: Object.values(PORTS).includes(s.port) ? PORTS[kind] ?? s.port : s.port }) }}><option value="ssh">SSH</option><option value="rdp">Desktop (RDP)</option><option value="vnc">Desktop (VNC)</option><option value="serial">Serial port</option><option value="telnet">Telnet</option><option value="rlogin">Rlogin</option><option value="raw">Raw TCP</option></select></label>
    {s.kind === 'serial' ? <><label>Serial port<input list="ports" value={s.host} placeholder="COM3 or /dev/ttyUSB0" spellCheck={false} onChange={(e) => p({ host: e.target.value })} /><datalist id="ports">{ports.map((x) => <option key={x} value={x} />)}</datalist></label><label>Speed<input type="number" min={50} value={s.baud} onChange={(e) => p({ baud: Number(e.target.value) })} /></label>{text('Format (add x or h for flow control)', 'serial', '8N1')}</>
      : <>{text('Host', 'host', 'server.example')}<label>Port<input type="number" min={1} max={65535} value={s.port} onChange={(e) => p({ port: Number(e.target.value) })} /></label></>}
    {(s.kind === 'ssh' || s.kind === 'rlogin' || s.kind === 'rdp') && text('User', 'user', s.kind === 'rdp' ? 'DOMAIN\\name or name' : '')}{text('Name', 'name', 'Same as the host')}{text('Folder', 'folder', 'Work/Web')}<label>Tags<input value={s.tags.join(' ')} onChange={(e) => p({ tags: e.target.value.split(' ') })} onBlur={() => p({ tags: s.tags.filter(Boolean) })} /></label>
    {s.kind === 'ssh' && <>{text('Private key file', 'keyPath', '~/.ssh/id_ed25519')}<label>Key passphrase<input type="password" autoComplete="off" value={pp} placeholder={s.passphraseId ? 'Saved. Type to replace.' : 'Not saved'} onChange={(e) => setPp(e.target.value)} /></label>
    </>}{(s.kind === 'ssh' || s.kind === 'rdp') && <label>Password<input type="password" autoComplete="off" value={pw} placeholder={s.passwordId ? 'Saved. Type to replace.' : 'Not saved: asked each time'} onChange={(e) => setPw(e.target.value)} /></label>}
    {s.kind !== 'serial' && <><label>Jump host<select value={s.jump ?? ''} onChange={(e) => p({ jump: e.target.value || null })}><option value="">None</option>{all.filter((x) => x.id !== s.id && x.kind === 'ssh').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>{s.kind !== 'rdp' && text('Proxy', 'proxy', 'socks5://host:1080')}</>}
    {s.kind === 'ssh' && <><label>tmux<select value={s.tmux} onChange={(e) => p({ tmux: e.target.value as Session['tmux'] })}><option value="auto">Ask when the server has it</option><option value="always">Always</option><option value="off">Never</option></select></label>{text('tmux session', 'tmuxSession')}{text('Command after sign-in', 'startCommand')}
    <label>Environment (NAME=value, one per line; the server must allow them)<textarea rows={2} defaultValue={Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join('\n')} onChange={(e) => p({ env: Object.fromEntries(e.target.value.split('\n').map((l) => /^([A-Za-z_]\w*)=(.*)$/.exec(l.trim())).filter((m) => m !== null).map((m) => [m[1], m[2]])) })} /></label></>}
    <div className="checks">{s.kind === 'ssh' && <>{tick('useAgent', 'Use keys from the SSH agent')}{tick('agentForward', 'Let this server use my SSH agent (only for servers you fully trust)')}{tick('x11', 'Show graphical programs from this server (it can then see and control other windows on that display)')}{tick('compress', 'Compress (slow links)')}</>}{s.kind === 'rdp' && tick('rdpAllowTls', 'Allow servers without network level authentication (the server is then not verified; use a jump host)')}{(s.kind === 'vnc' || s.kind === 'rdp') && tick('viewOnly', 'View only')}{s.kind !== 'vnc' && s.kind !== 'rdp' && tick('log', 'Keep a log of what is shown')}{tick('production', 'Production: confirm before typing to many servers at once')}</div>
    {(['telnet', 'rlogin', 'raw', 'vnc'] as string[]).includes(s.kind) && <p className="err">This kind is not encrypted. Use a jump host so it travels inside SSH, or keep it on a network you trust.</p>}
    {err && <p className="err" role="alert">{err}</p>}
    <div className="end">{(s.passwordId || s.passphraseId) && <button type="button" onClick={async () => { try { for (const passphrase of [false, true]) if (passphrase ? s.passphraseId : s.passwordId) set(await call<Session>('session_secret', { id: s.id, passphrase, value: null })) } catch (e) { setErr(String(e)) } }}>Forget saved secrets</button>}<span className="grow" /><button type="button" onClick={onClose}>Cancel</button><button className="primary">Save</button></div>
  </form></Modal>
}
/** Makes sure the vault is open, asking for (or setting) the master password. */
export async function ready(): Promise<boolean> {
  const st = await call<'new' | 'locked' | 'open'>('vault_state')
  if (st === 'open') return true
  const v = await ui.prompt(st === 'new' ? 'Choose a master password' : 'Unlock saved passwords', st === 'new' ? 'It protects saved passwords. It cannot be recovered if you forget it.' : 'Master password', '', true)
  if (!v) return false
  try {
    if (st === 'new') { if ((await ui.prompt('Master password', 'Type it once more', '', true)) !== v) { ui.notify('The two did not match.'); return false } await call('vault_create', { password: v }) } else await call('vault_unlock', { password: v })
    return true
  } catch (e) { ui.notify(String(e)); return false }
}
export function About({ onClose }: { onClose(): void }) {
  const [up, setUp] = useState('')
  const check = async () => {
    setUp('Checking…')
    try {
      const r = await call<{ current: string; version: string | null; notes: string | null }>('update_check')
      if (!r.version) return setUp('This is the newest version.')
      setUp(`Version ${r.version} is available.`)
      if (await ui.confirm(`Update to ${r.version}?`, `${r.notes ?? ''}\n\nThe app closes and starts again. Open connections end; tmux sessions keep running.`, 'Update')) await call('update_install', { version: r.version })
    } catch (e) { setUp(String(e)) }
  }
  return <Modal title="Linehouse" onClose={onClose}><p>Version {version}. By OGCrafts. MIT licence.</p><p>Your sessions, passwords and files stay on this computer and the servers you connect to. Nothing is sent anywhere else.</p><p><button onClick={() => void check()}>Check for updates</button> <button onClick={() => void ui.link('mailto:hello@ogcrafts.cloud?subject=Linehouse')}>Send feedback</button> <span role="status">{up}</span></p>{changelog.releases.map((r) => <section key={r.version}><h3>{r.version}</h3><ul>{r.changes.map((c) => <li key={c}>{c}</li>)}</ul></section>)}<div className="end"><button autoFocus onClick={onClose}>Close</button></div></Modal>
}
