import type { Entry, Session } from './api'
export interface Stats { name: string; cpuBusy: number; cpuAll: number; memUsed: number; memAll: number; diskUsed: number; diskAll: number; netIn: number; netOut: number; uptime: number; replyMs: number; cwd: string | null }
export interface Reading { s: Stats; at: number }
const gb = (n: number) => { const g = n / 2 ** 30; return g >= 10 ? String(Math.round(g)) : g.toFixed(1) }
const rate = (bytes: number, ms: number) => { const m = (bytes * 8) / 1e6 / (ms / 1000); return m >= 100 ? String(Math.round(m)) : m.toFixed(m >= 10 ? 1 : 2) }
export function uptime(s: number) { const d = Math.floor(s / 86400), h = Math.floor(s / 3600); return d >= 3 ? `${d} days` : h >= 1 ? `${h} ${h === 1 ? 'hour' : 'hours'}` : `${Math.max(1, Math.floor(s / 60))} min` }
/** What the status strip says. Rates need two readings; a restarted server (counters went back) shows none. */
export function status(now: Reading, before: Reading | null): { k: string; v: string; pct?: number }[] {
  const s = now.s, o: { k: string; v: string; pct?: number }[] = [], p = before && before.at < now.at ? before : null
  if (p && s.cpuAll > p.s.cpuAll && s.cpuBusy >= p.s.cpuBusy) { const c = Math.min(100, Math.round((100 * (s.cpuBusy - p.s.cpuBusy)) / (s.cpuAll - p.s.cpuAll))); o.push({ k: 'CPU', v: `${c}%`, pct: c }) }
  if (s.memAll) o.push({ k: 'Memory', v: `${gb(s.memUsed)} of ${gb(s.memAll)} GB`, pct: Math.round((100 * s.memUsed) / s.memAll) })
  if (s.diskAll) { const d = Math.round((100 * s.diskUsed) / s.diskAll); o.push({ k: 'Disk', v: `${d}%`, pct: d }) }
  if (p && s.netIn >= p.s.netIn && s.netOut >= p.s.netOut) o.push({ k: 'Network', v: `${rate(s.netOut - p.s.netOut, now.at - p.at)} up, ${rate(s.netIn - p.s.netIn, now.at - p.at)} down Mb/s` })
  if (s.uptime) o.push({ k: 'Up', v: uptime(s.uptime) })
  if (s.replyMs) o.push({ k: 'Reply', v: `${s.replyMs} ms` })
  return o
}
/** A host's line colour: production is always red, then its own colour, then one picked from its group's name. */
export function lineOf(s: Pick<Session, 'production' | 'color' | 'folder'> | undefined): string {
  if (!s) return 'var(--muted)'
  if (s.production) return 'var(--danger)'
  if (/^#[0-9a-fA-F]{6}$/.test(s.color)) return s.color
  let h = 0
  for (const c of s.folder) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return ['var(--good)', 'var(--info)', 'var(--warn)', 'var(--violet)'][s.folder ? h % 4 : 0]
}
export type Sort = { by: 'name' | 'size' | 'modified'; down: boolean }
/** Folders first; hidden files only when asked for. */
export function arrange(l: Entry[], sort: Sort, hidden: boolean): Entry[] {
  const name = (a: Entry, b: Entry) => a.name.localeCompare(b.name, undefined, { numeric: true })
  const f = (a: Entry, b: Entry) => (sort.by === 'name' ? name(a, b) : a[sort.by] - b[sort.by] || name(a, b))
  return l.filter((e) => hidden || !e.name.startsWith('.')).sort((a, b) => Number(b.dir) - Number(a.dir) || (sort.down ? f(b, a) : f(a, b)))
}
export function when(sec: number, now = new Date()): string {
  if (!sec) return ''
  const d = new Date(sec * 1000)
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return d.toLocaleDateString(undefined, d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { month: 'short', year: 'numeric' })
}
/** The `cd` line for a folder, or null when the name could end the line. */
export function cdLine(dir: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f-\x9f]/.test(dir)) return null
  return `cd ${/^[\w./+@%-]+$/.test(dir) ? dir : `'${dir.replace(/'/g, "'\\''")}'`}`
}
