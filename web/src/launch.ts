import './theme.css'
import './catalog/catalog.css'
import './access/access.css'
// The private launcher verifies the listener before handing the catalog key
// to this tab. Resource pages still use the same scoped keys as the CLI.
import { preparePreferences } from './local-preferences'
import { acceptHome, homeKey, credential } from './local-access'

function homeStorage(): Storage {
  try { return localStorage } catch { return sessionStorage }
}

async function prepareLocalPage() {
  if (document.querySelector('meta[name="scena-access"]')?.getAttribute('content') !== 'local') return
  const { pathname, search, hash } = location
  const launch = pathname === '/' && credential.test(hash.slice(1)) ? hash.slice(1) : null
  if (launch) history.replaceState(null, '', pathname + search)
  const resource = pathname.match(/^\/(boards|reviews)\/([a-f0-9-]{36})$/)
  if (pathname !== '/' && (!resource || hash && !(resource[1] === 'reviews' && credential.test(hash.slice(1))) || new URLSearchParams(search).has('capture'))) return

  const storage = homeStorage()
  const saved = storage.getItem(homeKey)
  for (const key of new Set([launch, saved])) {
    if (!key || !credential.test(key)) continue
    const response = await fetch('/api/home' + (resource ? pathname : ''), {
      method: 'POST', headers: { Authorization: 'Bearer ' + key },
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4000),
    })
    if (response.status === 403) {
      if (storage.getItem(homeKey) === key) storage.removeItem(homeKey)
      continue
    }
    if (!response.ok) return
    acceptHome(key)
    if (launch === key) storage.setItem(homeKey, key)
    if (resource && !hash) {
      const token = await response.text()
      const prefix = resource[1] === 'boards' ? 'scena/board' : '/api'
      if (credential.test(token)) sessionStorage.setItem(prefix + pathname, token)
    }
    return
  }
}

// Keep direct links usable when browser storage or the owner is unavailable.
void prepareLocalPage().catch(() => undefined).then(async () => {
  // Fetch preferences alongside the app bundle, before any first-use prompts.
  const preferences = preparePreferences().catch(() => undefined)
  const app = await import('./main')
  await preferences
  app.render()
})
