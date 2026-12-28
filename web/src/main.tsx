import { CanvasApp } from './canvas/route'
import { HostedApp } from './access/hosted-app'
import { authenticated } from './access/hosted-api'
import { createRoot } from 'react-dom/client'
import { CatalogApp } from './catalog/catalog-app'
import { ReviewApp } from './review/review-app'
import { OpeningScreen } from './ui/opening'
import { ReviewTheme } from './ui/review-theme'

const isReview = location.pathname.startsWith('/reviews/')
const board = location.pathname.match(/^\/boards\/([a-f0-9-]+)$/)?.[1]
// CLI capture uses a read-only browser with API authorization. A login
// session and a browser CSRF token are only needed for interactive editing.
const capture = board && new URLSearchParams(location.search).get('capture') === '1'
export function render() {
  createRoot(document.getElementById('root')!).render(
    <ReviewTheme>
      <OpeningScreen label={board ? 'Opening canvas…' : isReview ? 'Opening review…' : 'Opening Scena…'}>
        {authenticated && !capture ? <HostedApp review={isReview} board={board} /> :
          board ? <CanvasApp id={board} /> : isReview ? <ReviewApp /> : <CatalogApp />}
      </OpeningScreen>
    </ReviewTheme>,
  )
}
