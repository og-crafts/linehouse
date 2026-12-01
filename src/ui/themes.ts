import type { ITheme } from '@xterm/xterm'
import type { Look, Prefs } from './state'
const night = { black: '#2a2a2d', red: '#f0686c', green: '#4cc38a', yellow: '#e2a336', blue: '#6aa8f0', magenta: '#b59cff', cyan: '#5fc6d0', white: '#d6d6d9', brightBlack: '#85858b', brightRed: '#ff8f92', brightGreen: '#7fddb4', brightYellow: '#ffc24d', brightBlue: '#9dc8ff', brightMagenta: '#d2b4ff', brightCyan: '#93e5ea', brightWhite: '#ffffff' }
const day = { black: '#171717', red: '#b92025', green: '#126b33', yellow: '#855000', blue: '#1d5fa8', magenta: '#6b3fa0', cyan: '#0d6470', white: '#5a5a5e', brightBlack: '#62626a', brightRed: '#9c1a1f', brightGreen: '#0f5a2b', brightYellow: '#704400', brightBlue: '#164d8a', brightMagenta: '#583487', brightCyan: '#0a535d', brightWhite: '#171717' }
const themes: Record<Look, ITheme> = {
  graphite: { background: '#121213', foreground: '#ededed', cursor: '#ffb020', cursorAccent: '#121213', selectionBackground: '#46391f', ...night },
  'graphite-day': { background: '#fafafa', foreground: '#171717', cursor: '#a86500', cursorAccent: '#fafafa', selectionBackground: '#ffe3ad', ...day },
  grove: { background: '#0d1410', foreground: '#f2f6ef', cursor: '#6ee7a0', cursorAccent: '#0d1410', selectionBackground: '#234a35', ...night, green: '#6ee7a0', yellow: '#f0a070', red: '#f08a78' },
  'grove-day': { background: '#ffffff', foreground: '#1c2a22', cursor: '#2c6e3f', cursorAccent: '#ffffff', selectionBackground: '#cfe6cf', ...day, green: '#2c6e3f', yellow: '#a04a1a' },
}
export const themeOf = (p: Prefs) => themes[p.theme]
