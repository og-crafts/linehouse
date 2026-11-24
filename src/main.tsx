import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import './ui/app.css'
import { App } from './ui/App'
createRoot(document.getElementById('root')!).render(<App />)
