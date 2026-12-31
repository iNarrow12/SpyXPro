import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource/instrument-serif/400.css'
import '@fontsource/instrument-serif/400-italic.css'
import App from './app/App'
import { applyTheme, loadPrefs } from './logic/preferences'
import './styles/index.css'

// Apply the saved light/dark theme before the first paint.
applyTheme(loadPrefs().theme)

// StrictMode is not used here: its double mount in development would request
// the camera and microphone twice and race presence writes in Firestore.
const container = document.getElementById('root')
if (!container) throw new Error('Root element #root was not found.')

createRoot(container).render(<App />)
