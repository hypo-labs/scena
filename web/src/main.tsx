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
createRoot(document.getElementById('root')!).render(
  <ReviewTheme automatic={authenticated}>
    {authenticated ? <HostedApp review={isReview} /> : isReview ? <ReviewApp /> : <CatalogApp />}
  </ReviewTheme>,
)
