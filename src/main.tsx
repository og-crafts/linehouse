import { createRoot } from 'react-dom/client'
import '@fontsource-variable/manrope/index.css'
import '@xterm/xterm/css/xterm.css'
import './tokens.css'
import '../kit/ui/kit.css'
import './ui/app.css'
import { App } from './ui/App'
// A file dropped anywhere else must not replace the app.
for (const e of ['dragover', 'drop'] as const) addEventListener(e, (x) => x.preventDefault())
createRoot(document.getElementById('root')!).render(<App />)
