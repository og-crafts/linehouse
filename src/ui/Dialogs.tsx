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
export function SessionForm({ start, all, onClose, onSaved }: { start: Session | null; all: Session[]; onClose(): void; onSaved(): void }) {
  const [s, set] = useState<Session>(start ?? blank()), [err, setErr] = useState(''), [pw, setPw] = useState(''), [pp, setPp] = useState('')
  const p = (x: Partial<Session>) => set({ ...s, ...x })
  const text = (label: string, k: 'name' | 'folder' | 'host' | 'user' | 'keyPath' | 'startCommand' | 'tmuxSession', ph = '') => <label>{label}<input value={s[k]} placeholder={ph} spellCheck={false} onChange={(e) => p({ [k]: e.target.value })} /></label>
  const save = async () => {
    try {
      const x = await call<Session>('session_save', { session: s }); set(x)
      if (pw) { if (!(await ready())) return; await call('session_secret', { id: x.id, passphrase: false, value: pw }) }
      if (pp) { if (!(await ready())) return; await call('session_secret', { id: x.id, passphrase: true, value: pp }) }
      onSaved()
    } catch (e) { setErr(String(e)) }
  }
  return <Modal title={start?.id ? 'Edit session' : 'New session'} onClose={onClose} wide><form className="grid" onSubmit={(e) => { e.preventDefault(); void save() }}>
    {text('Host', 'host', 'server.example')}<label>Port<input type="number" min={1} max={65535} value={s.port} onChange={(e) => p({ port: Number(e.target.value) })} /></label>{text('User', 'user')}{text('Name', 'name', 'Same as the host')}{text('Folder', 'folder', 'Work/Web')}<label>Tags<input value={s.tags.join(' ')} onChange={(e) => p({ tags: e.target.value.split(' ') })} onBlur={() => p({ tags: s.tags.filter(Boolean) })} /></label>
    {text('Private key file', 'keyPath', '~/.ssh/id_ed25519')}<label>Key passphrase<input type="password" autoComplete="off" value={pp} placeholder={s.passphraseId ? 'Saved. Type to replace.' : 'Not saved'} onChange={(e) => setPp(e.target.value)} /></label>
    <label>Password<input type="password" autoComplete="off" value={pw} placeholder={s.passwordId ? 'Saved. Type to replace.' : 'Not saved: asked each time'} onChange={(e) => setPw(e.target.value)} /></label>
    <label>Jump host<select value={s.jump ?? ''} onChange={(e) => p({ jump: e.target.value || null })}><option value="">None</option>{all.filter((x) => x.id !== s.id && x.kind === 'ssh').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
    <label>tmux<select value={s.tmux} onChange={(e) => p({ tmux: e.target.value as Session['tmux'] })}><option value="auto">Ask when the server has it</option><option value="always">Always</option><option value="off">Never</option></select></label>{text('tmux session', 'tmuxSession')}{text('Command after sign-in', 'startCommand')}
    <div className="checks"><label><input type="checkbox" checked={s.useAgent} onChange={(e) => p({ useAgent: e.target.checked })} /> Use keys from the SSH agent</label><label><input type="checkbox" checked={s.agentForward} onChange={(e) => p({ agentForward: e.target.checked })} /> Let this server use my SSH agent (only for servers you fully trust)</label><label><input type="checkbox" checked={s.production} onChange={(e) => p({ production: e.target.checked })} /> Production: confirm before typing to many servers at once</label></div>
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
  return <Modal title="OutReach" onClose={onClose}><p>Version {version}. By OGCrafts. MIT licence.</p><p>Your sessions, passwords and files stay on this computer and the servers you connect to. Nothing is sent anywhere else.</p><p><button onClick={() => void check()}>Check for updates</button> <button onClick={() => void ui.link('mailto:hello@ogcrafts.cloud?subject=OutReach')}>Send feedback</button> <span role="status">{up}</span></p>{changelog.releases.map((r) => <section key={r.version}><h3>{r.version}</h3><ul>{r.changes.map((c) => <li key={c}>{c}</li>)}</ul></section>)}<div className="end"><button autoFocus onClick={onClose}>Close</button></div></Modal>
}
