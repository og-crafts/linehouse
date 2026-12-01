import { useState } from 'react'
import { useModal } from '../../kit/ui/Dialogs'
import { call, type Ask, type StepName } from '../core/api'
import { pastePlan } from '../core/text'
import { ui } from './state'
import { version } from '../../package.json'
import changelog from '../../changelog.json'
export function Modal({ title, onClose, children, wide }: { title: string; onClose(): void; children: React.ReactNode; wide?: boolean }) {
  const r = useModal()
  return <dialog ref={r} className={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }}><h2>{title}</h2>{children}</dialog>
}
export type Box = { t: 'confirm'; title: string; detail: string; ok: string; danger?: boolean; done(v: boolean): void } | { t: 'prompt'; title: string; label: string; value: string; hidden?: boolean; done(v: string | null): void }
export function BoxView({ b }: { b: Box }) {
  const [v, setV] = useState(b.t === 'prompt' ? b.value : '')
  if (b.t === 'confirm') return <Modal title={b.title} onClose={() => b.done(false)}><pre className="detail">{b.detail}</pre><div className="end"><button data-focus onClick={() => b.done(false)}>Cancel</button><button className={b.danger ? 'danger' : 'primary'} onClick={() => b.done(true)}>{b.ok}</button></div></Modal>
  return <Modal title={b.title} onClose={() => b.done(null)}><form onSubmit={(e) => { e.preventDefault(); b.done(v) }}><label>{b.label}<input data-focus type={b.hidden ? 'password' : 'text'} value={v} onChange={(e) => setV(e.target.value)} /></label><div className="end"><button type="button" onClick={() => b.done(null)}>Cancel</button><button className="primary">OK</button></div></form></Modal>
}
const STEP: Record<StepName, [string, string, 'good' | 'warnText']> = { reached: ['Reached', 'Done', 'good'], keyKnown: ['Server key matches the saved one', 'Done', 'good'], keyAccepted: ['Server key accepted', 'Done', 'good'], keyRefused: ['Key file', 'Not accepted', 'warnText'], agentRefused: ['Keys from the SSH agent', 'Not accepted', 'warnText'], passwordRefused: ['Password', 'Not accepted', 'warnText'], signedIn: ['Signed in', 'Done', 'good'] }
export interface StepAt { cell: string; host: string; step: StepName }
/** What the sign-in asks, in its terminal; questions without a terminal come as a dialog. */
export function AskView({ a, steps, done }: { a: Ask; steps?: StepAt[]; done(): void }) {
  const [v, setV] = useState(''), [keep, setKeep] = useState(false)
  const reply = (yes: boolean, save = false) => { void call('answer', { id: a.id, yes, value: yes ? v : null, save }); setV(''); done() }
  const send = async () => reply(true, a.t === 'secret' && keep && !!a.slot && (await ready()))
  const box = (title: string, body: React.ReactNode) => steps ? <div className="box col" role="dialog" aria-label={title}><h1>{title}</h1>{steps.length > 0 && <div>{steps.map((s, i) => <div key={i} className="li slim"><span className="grow">{STEP[s.step][0]}{s.step === 'reached' ? ` ${s.host}` : ''}</span><span className={STEP[s.step][2]}>{STEP[s.step][1]}</span></div>)}</div>}{body}</div> : <Modal title={title} onClose={() => reply(false)}>{body}</Modal>
  if (a.t === 'host') return box(`First connection to ${a.host}`, <><p>Check that this fingerprint matches the server’s. If you did not expect a new server, cancel.</p><p className="mono fp well">{a.kind}<br />{a.fingerprint}</p><p className="muted">{a.host}, port {a.port}</p><div className="bar"><button className="primary" onClick={() => reply(true)}>Trust and connect</button><button data-focus onClick={() => reply(false)}>Cancel</button></div></>)
  return box(a.slot === 'passphrase' ? 'Unlock your key' : `Sign in to ${a.title}`, <form className="col" onSubmit={(e) => { e.preventDefault(); void send() }}>{a.slot === 'passphrase' && <p className="mono cut">{a.title}</p>}<label className="f">{a.prompt}<input autoFocus data-focus type={a.echo ? 'text' : 'password'} value={v} autoComplete="off" onChange={(e) => setV(e.target.value)} /></label>{a.slot && <label className="ck"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /><span>Save it in the vault<span className="muted">Locked with your vault password. Never synced. Kept only if the sign-in works.</span></span></label>}<div className="bar"><button className="primary">Continue</button><button type="button" onClick={() => reply(false)}>Cancel</button></div></form>)
}
export interface PasteAsk { label: string; text: string; production: boolean; held: boolean }
export function PasteView({ p, done }: { p: PasteAsk; done(t: string | null): void }) {
  const [v, setV] = useState(p.text), plan = pastePlan(v, p.held)
  return <Modal title={`Paste ${plan.lines} ${plan.lines === 1 ? 'line' : 'lines'} into ${p.label}?`} onClose={() => done(null)} wide><p>{p.production ? 'This is a production server. ' : ''}{plan.runs ? `${plan.runs === plan.lines ? (plan.lines === 1 ? 'It runs' : 'They run') : plan.runs === 1 ? 'The first line runs' : `The first ${plan.runs} lines run`} as soon as you paste.` : 'The shell waits for Enter before it runs any of it.'}</p>
    <textarea className="mono" rows={6} aria-label="Text to paste" spellCheck={false} value={v} onChange={(e) => setV(e.target.value)} />
    <div className="end"><button data-focus onClick={() => done(null)}>Cancel</button>{plan.quiet !== null && plan.quiet !== v && <button onClick={() => done(plan.quiet)}>Paste without running</button>}<button className={p.production ? 'danger' : 'primary'} onClick={() => done(v)}>{plan.runs ? 'Paste and run' : 'Paste'}</button></div></Modal>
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
export async function checkUpdates(say: (t: string) => void) {
  say('Checking…')
  try {
    const r = await call<{ current: string; version: string | null; notes: string | null }>('update_check')
    if (!r.version) return say('This is the newest version.')
    say(`Version ${r.version} is available.`)
    if (await ui.confirm(`Update to ${r.version}?`, `${r.notes ?? ''}\n\nThe app closes and starts again. Open connections end; tmux sessions keep running.`, 'Update')) await call('update_install', { version: r.version })
  } catch (e) { say(String(e)) }
}
export function About({ onClose }: { onClose(): void }) {
  const [up, setUp] = useState('')
  return <Modal title="Linehouse" onClose={onClose}><p>Version {version}. By OGCrafts. MIT licence.</p><p>Your sessions, passwords and files stay on this computer and the servers you connect to. Nothing is sent anywhere else.</p><p><button onClick={() => void checkUpdates(setUp)}>Check for updates</button> <button onClick={() => void ui.link('mailto:hello@ogcrafts.cloud?subject=Linehouse')}>Send feedback</button> <span role="status">{up}</span></p>{changelog.releases.map((r) => <section key={r.version}><h3>{r.version}</h3><ul>{r.changes.map((c) => <li key={c}>{c}</li>)}</ul></section>)}<div className="end"><button data-focus onClick={onClose}>Close</button></div></Modal>
}
