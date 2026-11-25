import { expect, it } from 'vitest'
import { Frames, keyEvent, mouseButton, mouseMove, textEvents } from '../src/core/rdp'
it('puts cut messages back together and refuses nonsense', () => {
  const m = Uint8Array.from([3, 0, 0, 0, 1, 7, 8, 1, 0, 0, 0, 6]), f = new Frames(), got: number[][] = []
  for (const b of m) for (const x of f.push(Uint8Array.of(b))) got.push([x.kind, ...x.data])
  expect(got).toEqual([[1, 7, 8], [6]])
  expect(() => new Frames().push(Uint8Array.from([255, 255, 255, 255, 1]))).toThrow()
})
it('keys and mouse', () => {
  expect([...keyEvent('KeyH', true)!].slice(0, 3)).toEqual([1, 0, 0x23]); expect([...keyEvent('ArrowUp', false)!].slice(0, 3)).toEqual([1, 3, 0x48]); expect(keyEvent('Nope', true)).toBeNull()
  expect([...mouseMove(300, 2)]).toEqual([3, 0, 8, 44, 1, 2, 0, 0, 0]); expect(mouseButton(1, 1, 7, true)).toBeNull(); expect(textEvents('é').length).toBe(18)
})
