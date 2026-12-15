import { CanvasApp } from './canvas/route'
import { HostedApp } from './access/hosted-app'
import { authenticated } from './access/hosted-api'
import { createRoot } from 'react-dom/client'
import { CatalogApp } from './catalog/catalog-app'
import { ReviewApp } from './review/review-app'
import { ReviewTheme } from './ui/review-theme'
import './theme.css'
import './catalog/catalog.css'
import './access/access.css'

const isReview = location.pathname.startsWith('/reviews/')
const board = location.pathname.match(/^\/boards\/([a-f0-9-]+)$/)?.[1]
// CLI capture uses a read-only browser with API authorization. A login
// session and a browser CSRF token are only needed for interactive editing.
const capture = board && new URLSearchParams(location.search).get('capture') === '1'
createRoot(document.getElementById('root')!).render(
  <ReviewTheme automatic={authenticated}>
    {authenticated && !capture ? <HostedApp review={isReview} board={board} /> :
      board ? <CanvasApp id={board} /> : isReview ? <ReviewApp /> : <CatalogApp />}
  </ReviewTheme>,
)
