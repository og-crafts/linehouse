/** Lines of two texts side by side: same, only left, only right. Long texts are compared after their common start and end. */
export interface DiffLine { t: ' ' | '-' | '+'; s: string }
export function diff(a: string, b: string): DiffLine[] | null {
  const x = a.split(/\r?\n/), y = b.split(/\r?\n/)
  let p = 0, q = 0
  while (p < x.length && p < y.length && x[p] === y[p]) p++
  while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++
  const l = x.slice(p, x.length - q), r = y.slice(p, y.length - q), n = l.length, m = r.length
  if (n * m > 4_000_000) return null
  const w = m + 1, t = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = l[i] === r[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
  const o: DiffLine[] = x.slice(0, p).map((s) => ({ t: ' ', s }))
  let i = 0, j = 0
  while (i < n || j < m) {
    if (i < n && j < m && l[i] === r[j]) { o.push({ t: ' ', s: l[i] }); i++; j++ } else if (j >= m || (i < n && t[(i + 1) * w + j] >= t[i * w + j + 1])) o.push({ t: '-', s: l[i++] }); else o.push({ t: '+', s: r[j++] })
  }
  for (const s of x.slice(x.length - q)) o.push({ t: ' ', s })
  return o
}
/** Unchanged stretches are cut to a few lines around each change. */
export function around(d: DiffLine[], n = 3): (DiffLine | number)[] {
  const keep = d.map((_, i) => d.slice(Math.max(0, i - n), i + n + 1).some((x) => x.t !== ' ')), o: (DiffLine | number)[] = []
  d.forEach((x, i) => { if (keep[i]) o.push(x); else if (typeof o[o.length - 1] === 'number') (o[o.length - 1] as number)++; else o.push(1) })
  return o
}
export interface Row { key: string; name: string; sub: string; act: string; color: string; go(): void }
const score = (q: string, r: Row) => { const n = r.name.toLowerCase(); return n === q ? 0 : n.startsWith(q) ? 1 : n.split(/[^a-z0-9]+/).some((w) => w.startsWith(q)) ? 2 : n.includes(q) ? 3 : r.sub.toLowerCase().includes(q) ? 4 : 9 }
export function search(q: string, rows: Row[], max = 8): Row[] {
  const w = q.trim().toLowerCase()
  if (!w) return []
  return rows.map((r, i) => ({ r, i, n: score(w, r) })).filter((x) => x.n < 9).sort((a, b) => a.n - b.n || a.i - b.i).slice(0, max).map((x) => x.r)
}
/** "prod-web-1764049812345.log" */
export function logName(n: string): { title: string; at: number } { const m = /^(.*)-(\d{12,14})\.log$/.exec(n); return m ? { title: m[1], at: Number(m[2]) } : { title: n.replace(/\.log$/, ''), at: 0 } }
/** Known services, for the port list. */
export const SERVICE: Record<number, string> = { 21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'Mail', 53: 'Names (DNS)', 80: 'Web', 110: 'Mail (POP3)', 143: 'Mail (IMAP)', 443: 'Web, encrypted', 445: 'File sharing', 587: 'Mail', 993: 'Mail, encrypted', 1433: 'SQL Server', 1883: 'MQTT', 3000: 'Web', 3306: 'MySQL', 3389: 'Remote desktop', 5432: 'PostgreSQL', 5900: 'VNC', 6379: 'Redis', 8000: 'Web', 8080: 'Web', 8443: 'Web, encrypted', 9200: 'Search', 27017: 'MongoDB' }
