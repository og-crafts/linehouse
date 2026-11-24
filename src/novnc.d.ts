declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, channel: WebSocket, options?: Record<string, unknown>)
    viewOnly: boolean; scaleViewport: boolean; clipViewport: boolean; dragViewport: boolean; background: string
    focus(): void; disconnect(): void; sendCtrlAltDel(): void; clipboardPasteFrom(t: string): void; sendCredentials(c: never): void
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    addEventListener(type: string, cb: (e: any) => void): void
  }
}
