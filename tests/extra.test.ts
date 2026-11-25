import { expect, it } from 'vitest'
import { hits, readRules, readTabs, readWorkspaces, renew } from '../src/core/extra'
import { split, leaf, leaves } from '../src/core/layout'
const items = { a: { session: 's', shell: '', title: 'A' }, b: { session: null, shell: 'bash', title: 'B' } }
it('a saved workspace survives a round trip and gets new ids', () => {
  const t = { tree: split(leaf('a'), 'a', 'b', 'row'), at: 'b', items }
  const [r] = readTabs(JSON.parse(JSON.stringify([t])))
  expect(r).toEqual(t)
  let n = 0; const x = renew(r, () => `n${n++}`)
  expect(leaves(x.tree)).toEqual(['n0', 'n1']); expect(x.at).toBe('n1'); expect(x.items.n1.title).toBe('B')
})
it('damaged saved tabs are left out', () => {
  expect(readTabs(null)).toEqual([]); expect(readTabs([{ tree: leaf('zz'), at: 'zz', items }])).toEqual([])
  expect(readTabs([{ tree: { t: 'row', kids: [leaf('a'), leaf('a')], share: [.5, .5] }, at: 'a', items }])).toEqual([])
  expect(readTabs([{ tree: leaf('a'), at: 'gone', items }])[0].at).toBe('a')
  expect(readWorkspaces([{ id: 1 }, { id: 'x', name: 'w', tabs: 'no' }])).toEqual([{ id: 'x', name: 'w', tabs: [], tunnels: [] }])
})
it('highlight rules', () => {
  const { rules, bad } = readRules('error = #ff0000\n/\\b5\\d\\d\\b/=#00ff00\nnonsense\n/(/ = #000000\n/x*/ = #111111')
  expect(bad).toEqual(['nonsense', '/(/ = #000000'])
  expect(hits('ERROR 503 on 5030', rules.slice(0, 2))).toEqual([{ x: 0, n: 5, color: '#ff0000' }, { x: 6, n: 3, color: '#00ff00' }])
  expect(hits('abc', rules.slice(2))).toEqual([])
})
