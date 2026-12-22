import './theme.css'
import './catalog/catalog.css'
import './access/access.css'
// The private launcher verifies the listener before handing the catalog key
// to this tab. Resource pages still use the same scoped keys as the CLI.
const homeKey = 'scena/local-home'
const credential = /^[0-9a-f]{64}$/

async function prepareLocalPage() {
  if (document.querySelector('meta[name="scena-access"]')?.getAttribute('content') !== 'local') return
  const { pathname, search, hash } = location
  if (pathname === '/') {
    if (credential.test(hash.slice(1))) {
      history.replaceState(null, '', pathname + search)
      sessionStorage.setItem(homeKey, hash.slice(1))
    }
    return
  }
  const resource = pathname.match(/^\/(boards|reviews)\/([a-f0-9-]{36})$/)
  const key = sessionStorage.getItem(homeKey)
  if (!key || !resource || hash || new URLSearchParams(search).has('capture')) return

  const response = await fetch('/api/home' + pathname, {
    method: 'POST', headers: { Authorization: 'Bearer ' + key },
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4000),
  })
  if (response.status === 403) sessionStorage.removeItem(homeKey)
  if (!response.ok) return
  const token = await response.text()
  if (credential.test(token)) {
    const prefix = resource[1] === 'boards' ? 'scena/board' : '/api'
    sessionStorage.setItem(prefix + pathname, token)
  }
}

// Read scoped credentials before initializing either page. If storage is
// disabled or the owner restarted, retain the ordinary direct-link behavior.
void prepareLocalPage().catch(() => undefined).then(() => import('./main'))
