/** Messages from the remote desktop helper: [length u32 le][kind][payload], cut anywhere by the transport. */
export class Frames {
  private buf: Uint8Array = new Uint8Array(0)
  push(b: Uint8Array): { kind: number; data: Uint8Array }[] {
    const all = new Uint8Array(this.buf.length + b.length); all.set(this.buf); all.set(b, this.buf.length)
    const out: { kind: number; data: Uint8Array }[] = []
    let i = 0
    while (all.length - i >= 5) {
      const n = new DataView(all.buffer, i, 4).getUint32(0, true)
      if (n < 1 || n > 64 << 20) throw new Error('Unknown answer from the desktop helper.')
      if (all.length - i - 4 < n) break
      out.push({ kind: all[i + 4], data: all.slice(i + 5, i + 4 + n) }); i += 4 + n
    }
    this.buf = all.slice(i)
    return out
  }
}
export const u16 = (d: Uint8Array, i: number) => d[i * 2] | (d[i * 2 + 1] << 8)
function ev(kind: number, ...v: [number, number][]): Uint8Array {
  const b = new Uint8Array(9); b[0] = kind; let i = 1
  for (const [x, n] of v) { b[i] = x & 255; if (n === 2) b[i + 1] = (x >> 8) & 255; i += n }
  return b
}
export const resizeEvent = (w: number, h: number) => ev(4, [w, 2], [h, 2])
const MOVE = 0x0800, DOWN = 0x8000, WHEEL = 0x0200, HWHEEL = 0x0400, BUTTON = [0x1000, 0x4000, 0x2000]
export const mouseMove = (x: number, y: number) => ev(3, [MOVE, 2], [x, 2], [y, 2], [0, 2])
export const mouseButton = (x: number, y: number, b: number, down: boolean) => (BUTTON[b] ? ev(3, [BUTTON[b] | (down ? DOWN : 0), 2], [x, 2], [y, 2], [0, 2]) : null)
export const mouseWheel = (x: number, y: number, by: number, across: boolean) => ev(3, [across ? HWHEEL : WHEEL, 2], [x, 2], [y, 2], [Math.max(-255, Math.min(255, by)), 2])
/** Physical keys, by KeyboardEvent.code; 0x100 marks the extended ones. */
const K: Record<string, number> = { Escape: 1, Minus: 12, Equal: 13, Backspace: 14, Tab: 15, BracketLeft: 26, BracketRight: 27, Enter: 28, ControlLeft: 29, Semicolon: 39, Quote: 40, Backquote: 41, ShiftLeft: 42, Backslash: 43, Comma: 51, Period: 52, Slash: 53, ShiftRight: 54, NumpadMultiply: 55, AltLeft: 56, Space: 57, CapsLock: 58, NumLock: 69, ScrollLock: 70, Numpad7: 71, Numpad8: 72, Numpad9: 73, NumpadSubtract: 74, Numpad4: 75, Numpad5: 76, Numpad6: 77, NumpadAdd: 78, Numpad1: 79, Numpad2: 80, Numpad3: 81, Numpad0: 82, NumpadDecimal: 83, IntlBackslash: 86, F11: 87, F12: 88, NumpadEnter: 0x11c, ControlRight: 0x11d, NumpadDivide: 0x135, PrintScreen: 0x137, AltRight: 0x138, Home: 0x147, ArrowUp: 0x148, PageUp: 0x149, ArrowLeft: 0x14b, ArrowRight: 0x14d, End: 0x14f, ArrowDown: 0x150, PageDown: 0x151, Insert: 0x152, Delete: 0x153, MetaLeft: 0x15b, MetaRight: 0x15c, ContextMenu: 0x15d }
'1234567890'.split('').forEach((c, i) => (K[`Digit${c}`] = 2 + i)); 'QWERTYUIOP'.split('').forEach((c, i) => (K[`Key${c}`] = 16 + i)); 'ASDFGHJKL'.split('').forEach((c, i) => (K[`Key${c}`] = 30 + i)); 'ZXCVBNM'.split('').forEach((c, i) => (K[`Key${c}`] = 44 + i)); for (let i = 1; i <= 10; i++) K[`F${i}`] = 58 + i
export function keyEvent(code: string, down: boolean): Uint8Array | null { const k = K[code]; return k === undefined ? null : ev(1, [(down ? 0 : 1) | (k & 0x100 ? 2 : 0), 1], [k & 255, 1]) }
/** Text without a physical key (an input method, a paste). */
export function textEvents(t: string): Uint8Array { const o: number[] = []; for (let i = 0; i < t.length; i++) for (const f of [0, 1]) o.push(...ev(2, [f, 1], [t.charCodeAt(i), 2])); return Uint8Array.from(o) }
