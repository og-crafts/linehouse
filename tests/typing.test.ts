import { expect, it, vi } from 'vitest'
const sent: string[] = []
vi.mock('@tauri-apps/api/core', () => ({ Channel: class {}, invoke: (_c: string, a: { id: string; data: string }) => new Promise<void>((ok, no) => setTimeout(() => { if (a.id === 'dead') return no('ended'); sent.push(a.id + a.data); ok() }, a.data.startsWith('e') ? 30 : 1)) }))
import { typeTo } from '../src/core/api'
it('keys arrive in the order they were typed, however slow the first one is', async () => {
  for (const c of 'echo') typeTo('a', c)
  typeTo('b', 'x')
  await new Promise((r) => setTimeout(r, 120))
  expect(sent.filter((x) => x[0] === 'a').map((x) => x.slice(1)).join('')).toBe('echo')
  expect(sent[0]).toBe('bx') // one terminal never waits for another
})
it('a terminal that has ended drops what was typed and can be forgotten', async () => {
  for (const c of 'abc') typeTo('dead', c)
  await new Promise((r) => setTimeout(r, 30))
  typeTo('dead', 'd'); await new Promise((r) => setTimeout(r, 30))
  expect(sent.some((x) => x.startsWith('dead'))).toBe(false)
})
