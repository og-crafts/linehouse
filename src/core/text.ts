/** What a paste will do, so the person can decide. */
export function pasteRisk(text: string): 'none' | 'lines' {
  return /[\r\n]/.test(text.replace(/[\r\n]+$/, '')) || /[\r\n]$/.test(text) ? 'lines' : 'none'
}
/** With bracketed paste (`held`) the shell keeps the text until Enter. `quiet`: what to paste so that nothing runs, if that is possible. */
export function pastePlan(t: string, held: boolean): { lines: number; runs: number; quiet: string | null } {
  const q = t.replace(/[\r\n]+$/, ''), lines = q.split(/\r\n|\r|\n/).length
  return { lines, runs: held ? 0 : lines - (q === t ? 1 : 0), quiet: held || lines === 1 ? q : null }
}
/** Removes control characters (including the end-of-paste mark) that could act as key presses. */
// eslint-disable-next-line no-control-regex
export const cleanPaste = (t: string) => t.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x80-\x9f]/g, '')
export function fillSnippet(text: string, values: Record<string, string>): string { return text.replace(/\{\{(\w+)\}\}/g, (m, k) => (Object.hasOwn(values, k) ? values[k] : m)) }
export const snippetVars = (text: string) => [...new Set([...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))]
/** Plain text or /regex/ over name, host, user, folder and tags. A broken regex matches as plain text. */
export function matches(q: string, s: { name: string; host: string; user: string; folder: string; tags: string[] }): boolean {
  const hay = [s.name, s.host, s.user, s.folder, ...s.tags].join('\n')
  const m = /^\/(.+)\/$/.exec(q)
  if (m) { try { return new RegExp(m[1], 'i').test(hay) } catch { /* plain text below */ } }
  return q.toLowerCase().split(/\s+/).every((w) => hay.toLowerCase().includes(w))
}
export function size(n: number): string { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++ } return `${i && n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}` }
export const perms = (m: number) => [6, 3, 0].map((s) => ['r', 'w', 'x'].map((c, i) => ((m >> s) & (4 >> i) ? c : '-')).join('')).join('')
export const RETRY = [1, 2, 5, 10, 20, 30]
/** "user@host:port", as typed in Quick connect. */
export function parseTarget(t: string): { user: string; host: string; port: number } | null {
  const m = /^(?:ssh\s+)?([^@\s]+)@(\[[0-9a-fA-F:]+\]|[^:\s]+)(?::(\d{1,5}))?$/.exec(t.trim())
  if (!m) return null
  const port = Number(m[3] ?? 22)
  return port > 0 && port < 65536 && !m[2].startsWith('-') ? { user: m[1], host: m[2].replace(/^\[|\]$/g, ''), port } : null
}
