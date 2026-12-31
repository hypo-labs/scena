import { instanceName } from './instance'
import { CanvasApp } from './canvas/route'
import { HostedApp } from './access/hosted-app'
import { authenticated } from './access/hosted-api'
import { useSyncExternalStore } from 'react'
import { dismissPreferenceNotice, preferenceNotice, subscribePreferenceNotice } from './local-preferences'
import { IconButton } from './ui/controls'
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
function PreferenceNotice() {
  const notice = useSyncExternalStore(subscribePreferenceNotice, preferenceNotice)
  if (!notice) return null
  return <div data-ui className="fixed top-2 left-1/2 z-50 flex w-max max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-2 rounded-surface border border-solid border-border bg-panel px-3 py-2 text-sm text-ink shadow-lift">
    <span role="alert">{notice}</span>
    <IconButton icon="close" label="Dismiss preference notice" onClick={dismissPreferenceNotice} />
  </div>
}

export function render() {
  createRoot(document.getElementById('root')!).render(
    <ReviewTheme>
      <OpeningScreen label={board ? 'Opening canvas…' : isReview ? 'Opening review…' : `Opening ${instanceName}…`}>
        {authenticated && !capture ? <HostedApp review={isReview} board={board} /> :
          board ? <CanvasApp id={board} /> : isReview ? <ReviewApp /> : <CatalogApp />}
      </OpeningScreen>
      <PreferenceNotice />
    </ReviewTheme>,
  )
}
