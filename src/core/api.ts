import { Channel, invoke } from '@tauri-apps/api/core'
export interface TunnelDef { id: string; name: string; kind: 'local' | 'remote' | 'dynamic'; bind: string; bindPort: number; toHost: string; toPort: number; autoStart: boolean }
export interface Session { id: string; name: string; folder: string; tags: string[]; color: string; production: boolean; kind: 'ssh' | 'local' | 'telnet' | 'rlogin' | 'raw' | 'serial' | 'vnc' | 'rdp'; host: string; port: number; user: string; keyPath: string; useAgent: boolean; agentForward: boolean; jump: string | null; startCommand: string; tmux: 'auto' | 'always' | 'off'; tmuxSession: string; shell: string; passwordId: string | null; passphraseId: string | null; tunnels: TunnelDef[]; proxy: string; x11: boolean; compress: boolean; log: boolean; env: Record<string, string>; baud: number; serial: string; viewOnly: boolean; rdpAllowTls: boolean }
export const blank = (): Session => ({ id: '', name: '', folder: '', tags: [], color: '', production: false, kind: 'ssh', host: '', port: 22, user: '', keyPath: '', useAgent: true, agentForward: false, jump: null, startCommand: '', tmux: 'auto', tmuxSession: 'linehouse', shell: '', passwordId: null, passphraseId: null, tunnels: [], proxy: '', x11: false, compress: false, log: false, env: {}, baud: 115200, serial: '8N1', viewOnly: false, rdpAllowTls: false })
export interface Probe { version: string; native: boolean; sessions: { name: string; windows: number; attached: number; idle: number }[] }
export interface Entry { name: string; dir: boolean; link: boolean; size: number; modified: number; mode: number }
export interface Stamp { size: number; modified: number }
export type TNode = { t: 'pane'; id: number; w: number; h: number } | { t: 'row' | 'col'; w: number; h: number; kids: TNode[] }
export interface TWindow { id: number; name: string; active: boolean; zoomed: boolean; activePane: number; layout: TNode }
export type TEvent = { t: 'windows'; session: string; windows: TWindow[] } | { t: 'path'; pane: number; path: string } | { t: 'exit'; why: string; lost: boolean }
export type Action = { t: 'split'; pane: number; down: boolean } | { t: 'newWindow' } | { t: 'killPane'; pane: number } | { t: 'killWindow'; window: number } | { t: 'selectPane'; pane: number } | { t: 'selectWindow'; window: number } | { t: 'zoom'; pane: number } | { t: 'resizePane'; pane: number; w: number; h: number } | { t: 'renameWindow'; window: number; name: string } | { t: 'killSession' } | { t: 'detach' }
export type Ask = { id: string; cell: string; t: 'host'; host: string; port: number; kind: string; fingerprint: string } | { id: string; cell: string; t: 'secret'; title: string; prompt: string; echo: boolean; slot: 'password' | 'passphrase' | null }
export type StepName = 'reached' | 'keyKnown' | 'keyAccepted' | 'keyRefused' | 'agentRefused' | 'passwordRefused' | 'signedIn'
export interface Trusted { host: string; port: number; kind: string; fingerprint: string; single: boolean }
export interface KeyFile { name: string; path: string; line: string; added: boolean }
export type Over = 'no' | 'skip' | 'replace'
export type TermMsg = { k: 'data' | 'reset'; b: Uint8Array } | { k: 'exit'; why: string }
export function decode(raw: ArrayBuffer | number[]): TermMsg {
  const u = raw instanceof ArrayBuffer ? new Uint8Array(raw) : Uint8Array.from(raw)
  return u[0] === 2 ? { k: 'exit', why: new TextDecoder().decode(u.subarray(1)) } : { k: u[0] === 1 ? 'reset' : 'data', b: u.subarray(1) }
}
export const call = <T = void>(cmd: string, args: Record<string, unknown> = {}) => invoke<T>(cmd, args)
/** What is still to be sent to each terminal. One request at a time each: two in flight can overtake each other. */
const typed = new Map<string, string>()
export function typeTo(id: string, data: string) {
  const waiting = typed.get(id)
  if (waiting !== undefined) return void typed.set(id, waiting + data)
  typed.set(id, '')
  void (async () => {
    try { for (let d = data; d; d = typed.get(id) ?? '') { typed.set(id, ''); await call('term_write', { id, data: d }) } } catch { /* the terminal has ended; its view says so */ }
    typed.delete(id)
  })()
}
export function out(on: (m: TermMsg) => void) { const c = new Channel<ArrayBuffer | number[]>(); c.onmessage = (m) => on(decode(m)); return c }
export function channel<T>(on: (m: T) => void) { const c = new Channel<T>(); c.onmessage = on; return c }

/** One connection per session, shared by its terminals, files and tunnels; closed when the last user leaves. */
export interface Connected { conn: string; saved: boolean; note: string | null; tmux: Probe | null }
type Held = { p: Promise<Connected>; n: number; conn: string }
const held = new Map<string, Held>(), live = new Set<Held>()
/** `cell`: the terminal its questions show in; without one they show over the window. */
export function hold(session: string, cell = '') {
  let h = held.get(session)
  if (!h) {
    const mine: Held = h = { n: 0, conn: '', p: call<Connected>('connect', { id: session, cell }) }
    held.set(session, mine)
    mine.p.then((c) => { mine.conn = c.conn; live.add(mine) }, () => { if (held.get(session) === mine) held.delete(session) })
  }
  h.n++
  return h.p
}
/** Gives back exactly the connection that was held: after a reconnect the session has another one. */
export function release(session: string, conn: string) {
  for (const h of live) if (h.conn === conn) {
    if (--h.n <= 0) { live.delete(h); if (held.get(session) === h) held.delete(session); void call('disconnect', { conn }).catch(() => {}) }
    return
  }
}
/** The connection died: the next hold() makes a new one. Others still holding the dead one change nothing. */
export function connectedCount() { return [...live].length }
export async function drop(session: string, conn: string) {
  const h = held.get(session)
  if (h?.conn === conn) held.delete(session)
  for (const x of live) if (x.conn === conn) { live.delete(x); void call('disconnect', { conn }).catch(() => {}); for (const f of dropped) f(session) }
}
/** Told when a session's connection died, so panels can take the new one. */
export const dropped = new Set<(session: string) => void>()
