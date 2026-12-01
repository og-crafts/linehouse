import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { call, out, typeTo, type TermMsg } from '../core/api'
import { cleanPaste, pasteRisk } from '../core/text'
import { hits, readRules } from '../core/extra'
import { ui, type Prefs } from './state'
import { Follower, Hints, type Assist, type Shown } from './Assist'
import { themeOf } from './themes'

/** What feeds the terminal. `open` returns the core's terminal id. */
export interface Source {
  open(cols: number, rows: number, ch: ReturnType<typeof out>): Promise<string>
  onExit(why: string): void
  onInput?(data: string): void
  paste?(text: string): void
  /** tmux decides the size of its panes. */
  fixed?: { cols: number; rows: number }
}
const ACK = 64 * 1024
export function XTerm({ src, prefs, focused, onFocus, label, epoch = 0, assist, name, production = false }: { /** The host, for questions. */ name?: string; production?: boolean; src: Source; prefs: Prefs; focused: boolean; onFocus(): void; label: string; epoch?: number; assist?: Assist }) {
  const box = useRef<HTMLDivElement>(null), term = useRef<Terminal>(), fit = useRef<FitAddon>(), search = useRef<SearchAddon>(), id = useRef<string>()
  const live = useRef(src); live.current = src
  const pr = useRef(prefs); pr.current = prefs
  const host = useRef({ name, production }); host.current = { name, production }
  const help = useRef(assist); help.current = assist
  const follower = useRef<Follower>(), [hints, setHints] = useState<Shown | null>(null)
  const [find, setFind] = useState<string | null>(null)
  const doPaste = async (raw: string) => {
    const t = cleanPaste(raw)
    if (!t) return
    let go: string | null = t
    const h = host.current
    if (pasteRisk(t) === 'lines' && (pr.current.pasteWarn || h.production)) go = await ui.paste({ label: h.name ?? label, text: t, production: h.production, held: term.current?.modes.bracketedPasteMode ?? false })
    if (!go) return
    const x = cleanPaste(go); if (live.current.paste) live.current.paste(x); else term.current?.paste(x)
  }
  useEffect(() => {
    const t = new Terminal({ allowProposedApi: true, scrollback: prefs.scrollback, fontFamily: prefs.font, fontSize: prefs.fontSize, theme: themeOf(prefs), screenReaderMode: prefs.screenReader, macOptionIsMeta: true, linkHandler: { activate: (_e, u) => void ui.link(u) } })
    term.current = t
    const f = new FitAddon(), s = new SearchAddon(); fit.current = f; search.current = s
    t.loadAddon(f); t.loadAddon(s); t.loadAddon(new WebLinksAddon((_e, u) => void ui.link(u)))
    t.open(box.current!)
    // WebKitGTK shows WebGL canvases one frame late and leaves them blank after a resize (seen 2026-11-24).
    if (!(/Linux/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent))) try { const g = new WebglAddon(); g.onContextLoss(() => g.dispose()); t.loadAddon(g) } catch { /* the DOM renderer is fine */ }
    let gone = false, owed = 0
    const ack = (n: number) => { owed += n; if (id.current && (owed >= ACK || n === 0)) { const k = owed; owed = 0; if (k) void call('term_ack', { id: id.current, n: k }).catch(() => {}) } }
    let idle: ReturnType<typeof setTimeout> | undefined
    const on = (m: TermMsg) => {
      if (gone) return
      if (m.k === 'reset') follower.current?.reset()
      if (m.k === 'exit') return live.current.onExit(m.why)
      const n = m.k === 'data' ? m.b.length : 0
      t.write(m.b, () => { if (n) { ack(n); clearTimeout(idle); idle = setTimeout(() => ack(0), 50) } })
    }
    if (!src.fixed) f.fit()
    const size = src.fixed ?? { cols: t.cols, rows: t.rows }
    t.resize(size.cols, size.rows)
    live.current.open(t.cols, t.rows, out(on)).then((x) => { if (gone) void call('term_close', { id: x }); else { id.current = x; ack(0); if (!src.fixed && (t.cols !== size.cols || t.rows !== size.rows)) void call('term_resize', { id: x, cols: t.cols, rows: t.rows }) } }, (e) => { if (!gone) live.current.onExit(String(e)) })
    const go = (d: string) => { if (live.current.onInput) live.current.onInput(d); else if (id.current) typeTo(id.current, d) }
    const fo = follower.current = new Follower(t, () => help.current, go, setHints)
    const subs = [
      t.onData((d) => { fo.before(d); go(d) }), t.onWriteParsed(() => fo.after()), t.onScroll(() => fo.after()),
      t.onResize(({ cols, rows }) => { if (id.current && !live.current.fixed) void call('term_resize', { id: id.current, cols, rows }).catch(() => {}) }),
      t.onSelectionChange(() => { if (pr.current.copyOnSelect && t.hasSelection()) void navigator.clipboard.writeText(t.getSelection()).catch(() => {}) }),
    ]
    t.attachCustomKeyEventHandler((e) => {
      const mod = e.metaKey || (e.ctrlKey && e.shiftKey)
      if (e.type === 'keydown' && fo.key(e)) { e.preventDefault(); e.stopPropagation(); return false }
      if (e.type !== 'keydown' || !mod) return true
      const k = e.key.toLowerCase()
      if (k === 'c' && t.hasSelection()) { void navigator.clipboard.writeText(t.getSelection()); e.preventDefault(); return false }
      if (k === 'v') { e.preventDefault(); void navigator.clipboard.readText().then(doPaste).catch(() => ui.notify('The clipboard could not be read.')); return false }
      if (k === 'f') { e.preventDefault(); setFind(''); return false }
      return true
    })
    const el = box.current!
    // Colours finished lines only: a line still being written may change.
    let from = pr.current.highlights, rules = readRules(from).rules
    let seen = 0
    const marks: { dispose(): void }[] = []
    subs.push(t.onWriteParsed(() => {
      if (from !== pr.current.highlights) { from = pr.current.highlights; rules = readRules(from).rules }
      if (!rules.length) { seen = t.buffer.active.baseY + t.buffer.active.cursorY; return }
      const b = t.buffer.active
      if (b.type !== 'normal') return
      const end = b.baseY + b.cursorY
      if (seen > end) seen = end
      for (let y = Math.max(seen, end - 500); y < end; y++) {
        const line = b.getLine(y)?.translateToString(true) ?? ''
        for (const h of hits(line, rules)) { const m = t.registerMarker(y - end); if (!m) continue; const d = t.registerDecoration({ marker: m, x: h.x, width: h.n, foregroundColor: h.color }); if (d) marks.push(d); marks.push(m) }
      }
      seen = end
      while (marks.length > 2000) marks.shift()!.dispose()
    }))
    const menu = (e: MouseEvent) => { if (!pr.current.rightClickPaste) return; e.preventDefault(); if (t.hasSelection()) { void navigator.clipboard.writeText(t.getSelection()); t.clearSelection() } else void navigator.clipboard.readText().then(doPaste).catch(() => ui.notify('The clipboard could not be read.')) }
    el.addEventListener('contextmenu', menu)
    const pasted = (e: ClipboardEvent) => { e.preventDefault(); e.stopPropagation(); void doPaste(e.clipboardData?.getData('text/plain') ?? '') }
    el.addEventListener('paste', pasted, true)
    const ro = new ResizeObserver(() => { if (!live.current.fixed && el.clientWidth > 20 && el.clientHeight > 20) f.fit() })
    ro.observe(el)
    return () => { gone = true; fo.dispose(); clearTimeout(idle); ro.disconnect(); el.removeEventListener('paste', pasted, true); el.removeEventListener('contextmenu', menu); marks.forEach((m) => m.dispose()); subs.forEach((x) => x.dispose()); if (id.current) void call('term_close', { id: id.current }).catch(() => {}); id.current = undefined; t.dispose() }
    // A new epoch is a new connection.
  }, [epoch])
  useEffect(() => { const t = term.current; if (!t) return; t.options.theme = themeOf(prefs); t.options.fontSize = prefs.fontSize; t.options.fontFamily = prefs.font; t.options.screenReaderMode = prefs.screenReader; if (!live.current.fixed) fit.current?.fit() }, [prefs])
  useEffect(() => { if (src.fixed) term.current?.resize(src.fixed.cols, src.fixed.rows) }, [src.fixed?.cols, src.fixed?.rows])
  useEffect(() => { if (focused) term.current?.focus(); else follower.current?.reset() }, [focused, epoch])
  return (
    <div className={`xt${focused ? ' on' : ''}`} onMouseDown={onFocus} onFocus={onFocus} role="group" aria-label={label}>
      <div ref={box} className="xtBox" />
      {hints && <div className="over" style={{ fontFamily: prefs.font, fontSize: prefs.fontSize }}><Hints s={hints} take={(i) => { follower.current?.take(i); term.current?.focus() }} off={() => { const h = help.current?.host(); follower.current?.reset(); if (h) help.current?.off(h.id); term.current?.focus() }} /></div>}
      {find !== null && <form className="find" onSubmit={(e) => { e.preventDefault(); search.current?.findPrevious(find) }}>
        <input autoFocus aria-label="Find in terminal" value={find} onChange={(e) => { setFind(e.target.value); search.current?.findPrevious(e.target.value, { incremental: true }) }} onKeyDown={(e) => { if (e.key === 'Escape') { setFind(null); term.current?.focus() } if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); search.current?.findNext(find) } }} />
        <button type="button" className="icon" aria-label="Close find" onClick={() => { setFind(null); term.current?.focus() }}>×</button>
      </form>}
    </div>
  )
}
