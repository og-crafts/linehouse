import type { IMarker, Terminal } from '@xterm/xterm'
import { call, type Entry } from '../core/api'
import { anchor, doneLine, folderHints, nameHints, rank, follow, join, readSaved, remember, typedLine, wantsFolder, wantsNames, type Anchor, type Grid, type Hint, type Saved } from '../core/assist'

/** What a terminal needs to know about its host to suggest anything. */
export interface Host { id: string; on: boolean; conn: string; cwd: string }
export interface Assist { host(): Host | null; snippets(): { name: string; text: string; raw?: boolean }[]; off(id: string): void }

let saved: Saved = { cleared: 0, hosts: {} }, loaded: Promise<void> | null = null, timer: ReturnType<typeof setTimeout> | undefined
const disk = async () => readSaved(await call<unknown>('doc_get', { name: 'history' }))
const load = () => (loaded ??= disk().then((d) => { saved = join(saved, d) }, () => {}))
async function flush() {
  clearTimeout(timer); timer = undefined
  // Another window may have written, or cleared, meanwhile: join keeps the later clear.
  try { saved = join(saved, await disk()); await call('doc_set', { name: 'history', value: saved }) } catch { /* suggestions only */ }
}
function keep(host: string, line: string, cwd: string) {
  const next = remember(saved.hosts, host, line, cwd, Date.now())
  if (next === saved.hosts) return
  saved = { ...saved, hosts: next }; clearTimeout(timer); timer = setTimeout(() => void flush(), 1500)
}
addEventListener('pagehide', () => { if (timer) void flush() })
export async function clearHistory() { clearTimeout(timer); timer = undefined; saved = { cleared: Date.now(), hosts: {} }; await call('doc_set', { name: 'history', value: saved }) }

const cache = new Map<string, { at: number; v: Promise<unknown> }>()
function once<T>(key: string, f: () => Promise<T>): Promise<T> {
  const c = cache.get(key), now = Date.now()
  if (c && now - c.at < 8000) return c.v as Promise<T>
  if (cache.size > 60) cache.clear()
  const v = f(); cache.set(key, { at: now, v }); v.catch(() => cache.delete(key))
  return v
}
async function context(line: string, h: Host): Promise<Hint[]> {
  if (!h.conn) return []
  try {
    const n = wantsNames(line)
    if (n && h.cwd) {
      const names = await once(`${h.conn} ${n.what} ${h.cwd}`, () => n.what === 'branch' ? call<string[]>('git_branches', { conn: h.conn, dir: h.cwd }) : call<Entry[]>('file_list', { conn: h.conn, path: h.cwd }).then((l) => { const p = l.find((x) => x.name === 'package.json'); return p && !p.dir && !p.link && p.size < 300000 ? call<[string, unknown]>('file_read', { conn: h.conn, path: `${h.cwd}/package.json` }).then(([t]) => t) : '{}' }).then((t) => { const s = t.length < 300000 ? (JSON.parse(t) as { scripts?: unknown }).scripts : null; return s && typeof s === 'object' ? Object.keys(s) : [] }))
      return nameHints(line, n, names)
    }
    const f = wantsFolder(line, h.cwd)
    return f ? folderHints(line, f, await once(`${h.conn} dir ${f.dir}`, () => call<Entry[]>('file_list', { conn: h.conn, path: f.dir }))) : []
  } catch { return [] }
}
export interface Shown { hints: Hint[]; at: number; line: string; x: number; y: number; w: number; h: number }
/** Follows one terminal's command line. */
export class Follower {
  private a: Anchor | null = null; private mark: IMarker | undefined; private turn = 0; private line = ''; private hidden = ''; private t: ReturnType<typeof setTimeout> | undefined
  private shadow: string | null = ''; private gone = false; private later: ReturnType<typeof setTimeout> | undefined
  private done: { line: string; a: Anchor; mark: IMarker; host: Host; y: number; until: number } | null = null
  shown: Shown | null = null
  constructor(private term: Terminal, private assist: () => Assist | undefined, private send: (d: string) => void, private draw: (s: Shown | null) => void) { void load() }
  private grid(): Grid {
    const b = this.term.buffer.active
    return { x: b.cursorX, y: b.baseY + b.cursorY, cols: this.term.cols, alt: b.type !== 'normal', row: (y) => { const l = b.getLine(y); return l ? { text: l.translateToString(true), wrapped: l.isWrapped } : null }, cut: (y, from, to) => b.getLine(y)?.translateToString(false, from, to) ?? '' }
  }
  private host() { const h = this.assist()?.host(); return h?.on ? h : null }
  private set(s: Shown | null) { if (!s && !this.shown) return; this.shown = s; this.draw(s) }
  reset(keepDone = false) { this.turn++; clearTimeout(this.t); clearTimeout(this.later); this.shadow = ''; if (!keepDone) { this.done?.mark.dispose(); this.done = null } this.a = null; this.mark?.dispose(); this.mark = undefined; this.line = this.hidden = ''; this.set(null) }
  /** Just before a key goes out. */
  before(d: string) {
    const h = this.host()
    if (!h) return this.reset()
    if (d === '\r') {
      const m = this.mark
      this.done?.mark.dispose(); this.done = null
      if (this.a && m && !m.isDisposed && m.line >= 0 && this.shadow) { this.done = { line: this.shadow, a: this.a, mark: m, host: h, y: this.grid().y, until: Date.now() + 1500 }; this.mark = undefined }
      return this.reset(true)
    }
    // Pasted lines, Ctrl+C, Ctrl+D, Ctrl+Z: whatever was being typed is over.
    // eslint-disable-next-line no-control-regex
    if (/[\r\n\x03\x04\x1a]/.test(d)) return this.reset()
    // eslint-disable-next-line no-control-regex
    if (!this.a && !/^[\x00-\x1f\x7f]/.test(d)) { const a = anchor(this.grid()); if (a) { this.a = a; this.mark = this.term.registerMarker(0); this.shadow = '' } }
    if (this.a) { this.shadow = follow(this.shadow, d); if (this.shadow === null || this.shadow !== this.line + d) this.set(null); else if (this.shown && !this.shown.hints.some((x) => x.text.startsWith(this.shadow!))) this.set(null) }
  }
  /** After the screen changed. */
  after() {
    if (this.done) {
      const d = this.done, g = this.grid()
      if (Date.now() > d.until || d.mark.isDisposed) { d.mark.dispose(); this.done = null }
      else if (g.y > d.y) { const l = doneLine(g, d.a, d.mark.line); d.mark.dispose(); this.done = null; if (l === d.line.trimEnd()) keep(d.host.id, l, d.host.cwd) }
    }
    if (!this.a || !this.mark) return
    clearTimeout(this.t); this.t = setTimeout(() => { if (!this.gone) this.look() }, 40)
  }
  private look() {
    const h = this.host(), g = this.grid(), l = this.a && this.mark && !this.mark.isDisposed ? typedLine(g, this.a, this.mark.line) : null
    if (!h || l === null) return this.reset()
    // Only what was typed here and has come back: never letters still on their way, never text the server put there.
    if (this.shadow === null || l !== this.shadow) return this.set(null)
    if (l === this.line && this.shown) return
    this.line = l
    // Moved back inside the line: adding at the cursor would be wrong.
    if (!l.trim() || (this.hidden && l.startsWith(this.hidden)) || g.cut(g.y, g.x).trim()) return this.set(null)
    const n = ++this.turn, history = saved.hosts[h.id] ?? [], snippets = this.assist()?.snippets() ?? []
    const show = (context: Hint[]) => {
      if (n !== this.turn || !this.a || this.gone || this.shadow !== l) return
      const hints = rank(l, { history, cwd: h.cwd, now: Date.now(), context, snippets })
      const s = this.term.element?.querySelector('.xterm-screen')?.getBoundingClientRect(), b = this.term.buffer.active
      this.set(hints.length && s ? { hints, at: -1, line: l, x: b.cursorX, y: b.cursorY, w: s.width / this.term.cols, h: s.height / this.term.rows } : null)
    }
    show([])
    // The server is asked only once typing pauses.
    clearTimeout(this.later); this.later = setTimeout(() => void context(l, h).then((c) => { if (c.length) show(c) }), 180)
  }
  /** True = the key was used here and must not reach the terminal. */
  key(e: KeyboardEvent): boolean {
    const s = this.shown
    if (!s || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return false
    if (e.key === 'Tab' && !e.shiftKey) { this.take(Math.max(0, s.at)); return true }
    if (e.key === 'ArrowDown') { this.set({ ...s, at: (s.at + 1) % s.hints.length }); return true }
    // Up is the shell's own history until the list has been entered.
    if (e.key === 'ArrowUp' && s.at >= 0) { this.set({ ...s, at: s.at - 1 }); return true }
    if (e.key === 'Escape') { this.hidden = s.line; this.set(null); return true }
    return false
  }
  take(i: number) {
    const s = this.shown, h = s?.hints[i]
    if (!s || !h) return
    const l = this.a && this.mark && !this.mark.isDisposed ? typedLine(this.grid(), this.a, this.mark.line) : null
    this.set(null)
    // Only onto the very text it was made for, and never with Enter.
    if (l !== s.line || l !== this.shadow || !h.text.startsWith(l) || this.grid().cut(this.grid().y, this.grid().x).trim()) return
    this.shadow = h.text; this.turn++; clearTimeout(this.later); this.send(h.text.slice(l.length))
  }
  dispose() { this.gone = true; this.reset() }
}
export function Hints({ s, take, off }: { s: Shown; take(i: number): void; off(): void }) {
  const below = `${(s.y + 1) * s.h + 4}px`, cur = s.hints[Math.max(0, s.at)]
  const stop = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation() }
  return <>
    <span aria-hidden className="ghost" style={{ left: s.x * s.w, top: s.y * s.h, height: s.h, lineHeight: `${s.h}px` }}>{cur.text.slice(s.line.length)}</span>
    <div className="hints" onMouseDown={stop} style={{ left: `max(0px, min(${s.x * s.w}px, calc(100% - 440px)))`, ...(s.y > 10 ? { bottom: `calc(100% - ${s.y * s.h - 4}px)` } : { top: below }) }}>
      <div role="listbox" aria-label="Suggestions">{s.hints.map((h, i) => <div key={h.text} role="option" aria-selected={i === s.at} className={i === s.at ? 'hint on' : 'hint'} onClick={() => take(i)}><span className="grow"><span className="mono">{h.text}</span><span className="muted">{h.note}</span></span><span className="muted">{h.kind}</span></div>)}</div>
      <div className="hintKeys muted"><span>Tab completes, Enter runs what you typed, Esc hides</span><button className="flat" tabIndex={-1} onClick={off}>Off for this host</button></div>
    </div>
  </>
}
