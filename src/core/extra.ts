import { leaves, valid, type Tree } from './layout'
/** A saved set of tabs. Programs do not come back; sessions are opened again. */
export interface SavedLeaf { session: string | null; shell: string; title: string }
export interface SavedTab { tree: Tree; at: string; items: Record<string, SavedLeaf> }
export interface Workspace { id: string; name: string; tabs: SavedTab[]; tunnels: string[] }
export function readTabs(x: unknown): SavedTab[] {
  if (!Array.isArray(x)) return []
  return x.flatMap((t: SavedTab) => {
    if (!t || !valid(t.tree) || typeof t.items !== 'object' || !t.items) return []
    const ok = leaves(t.tree).every((id) => { const i = t.items[id]; return i && (i.session === null || typeof i.session === 'string') && typeof i.shell === 'string' && typeof i.title === 'string' })
    return ok && new Set(leaves(t.tree)).size === leaves(t.tree).length ? [{ tree: t.tree, at: leaves(t.tree).includes(t.at) ? t.at : leaves(t.tree)[0], items: t.items }] : []
  })
}
export function readWorkspaces(x: unknown): Workspace[] { return Array.isArray(x) ? x.flatMap((w) => (w && typeof w.id === 'string' && typeof w.name === 'string' ? [{ id: w.id, name: w.name, tabs: readTabs(w.tabs), tunnels: Array.isArray(w.tunnels) ? w.tunnels.filter((x: unknown) => typeof x === 'string') : [] }] : [])) : [] }
/** New ids, so the same workspace can be opened twice. */
export function renew(t: SavedTab, id: () => string): SavedTab {
  const map = new Map(leaves(t.tree).map((l) => [l, id()]))
  const walk = (n: Tree): Tree => (n.t === 'leaf' ? { t: 'leaf', id: map.get(n.id)! } : { ...n, kids: n.kids.map(walk) })
  return { tree: walk(t.tree), at: map.get(t.at)!, items: Object.fromEntries([...map].map(([a, b]) => [b, t.items[a]])) }
}
export interface Rule { text: string; color: string }
/** Rules as "word = colour" lines; /regex/ allowed. Bad lines are reported, not guessed. */
export function readRules(src: string): { rules: { re: RegExp; color: string }[]; bad: string[] } {
  const rules: { re: RegExp; color: string }[] = [], bad: string[] = []
  for (const l of src.split('\n').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(.+?)\s*=\s*(#[0-9a-fA-F]{6})$/.exec(l)
    if (!m) { bad.push(l); continue }
    const r = /^\/(.+)\/$/.exec(m[1])
    try { rules.push({ re: new RegExp(r ? r[1] : m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), color: m[2] }) } catch { bad.push(l) }
  }
  return { rules: rules.slice(0, 30), bad }
}
/** Places to colour in one line. */
export function hits(line: string, rules: { re: RegExp; color: string }[]) {
  const o: { x: number; n: number; color: string }[] = []
  if (line.length > 2000) return o
  for (const r of rules) { r.re.lastIndex = 0; let m: RegExpExecArray | null; while ((m = r.re.exec(line)) && o.length < 50) { if (!m[0]) { r.re.lastIndex++; continue } o.push({ x: m.index, n: m[0].length, color: r.color }) } }
  return o
}
