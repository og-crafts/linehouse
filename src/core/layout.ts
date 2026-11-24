/** The split tree: leaves are terminal ids, branches are rows or columns of shares. Pure, no React. */
export type Tree = { t: 'leaf'; id: string } | { t: 'row' | 'col'; kids: Tree[]; share: number[] }
export const leaf = (id: string): Tree => ({ t: 'leaf', id })
export const leaves = (n: Tree): string[] => (n.t === 'leaf' ? [n.id] : n.kids.flatMap(leaves))

/** Splits a leaf. A split in the same direction as its parent joins it instead of nesting. */
export function split(n: Tree, at: string, id: string, dir: 'row' | 'col'): Tree {
  if (n.t === 'leaf') return n.id === at ? { t: dir, kids: [n, leaf(id)], share: [0.5, 0.5] } : n
  const i = n.kids.findIndex((k) => k.t === 'leaf' && k.id === at)
  if (i >= 0 && n.t === dir) {
    const kids = [...n.kids], share = [...n.share], half = share[i] / 2
    kids.splice(i + 1, 0, leaf(id)); share.splice(i, 1, half, half)
    return { ...n, kids, share }
  }
  return { ...n, kids: n.kids.map((k) => split(k, at, id, dir)) }
}
/** Removes a leaf; its space goes to the siblings. Null when nothing is left. */
export function remove(n: Tree, id: string): Tree | null {
  if (n.t === 'leaf') return n.id === id ? null : n
  const kids: Tree[] = [], share: number[] = []
  n.kids.forEach((k, i) => { const r = remove(k, id); if (r) { kids.push(r); share.push(n.share[i]) } })
  if (!kids.length) return null
  if (kids.length === 1) return kids[0]
  const sum = share.reduce((a, b) => a + b, 0)
  return { ...n, kids, share: share.map((s) => s / sum) }
}
/** Moves the divider after child `i` of the branch at `path`; no side gets smaller than 8%. */
export function resize(n: Tree, path: number[], i: number, delta: number): Tree {
  if (n.t === 'leaf') return n
  if (path.length) return { ...n, kids: n.kids.map((k, j) => (j === path[0] ? resize(k, path.slice(1), i, delta) : k)) }
  if (i < 0 || i + 1 >= n.share.length) return n
  const share = [...n.share], sum = share[i] + share[i + 1], a = Math.min(sum - 0.08, Math.max(0.08, share[i] + delta))
  share[i] = a; share[i + 1] = sum - a
  return { ...n, share }
}
/** A saved layout may be damaged: only a well-formed tree comes back. */
export function valid(x: unknown, d = 0): x is Tree {
  const n = x as Tree
  if (!n || typeof n !== 'object' || d > 20) return false
  if (n.t === 'leaf') return typeof n.id === 'string'
  return (n.t === 'row' || n.t === 'col') && Array.isArray(n.kids) && Array.isArray(n.share) && n.kids.length > 1 && n.kids.length === n.share.length
    && n.share.every((s) => typeof s === 'number' && s > 0 && s <= 1) && n.kids.every((k) => valid(k, d + 1))
}
