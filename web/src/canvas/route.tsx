import { lazy, Suspense, useState } from 'react'
import type { ComponentProps } from 'react'
import { BrandLockup } from '../ui/review-theme'
import { readVisit } from './canvas-history'
import type { CanvasView } from './canvas-history'
import './opening.css'

const Editor = lazy(async () => ({ default: (await import('./canvas-app')).CanvasApp }))
type VisitProps = Omit<ComponentProps<typeof Editor>, 'onOpeningChange'>

// Keep one loading screen through the editor download and the first board read.
function CanvasVisit(props: VisitProps) {
  const [opening, setOpening] = useState(true)
  return <>
    <Suspense fallback={null}>
      <Editor {...props} onOpeningChange={setOpening} />
    </Suspense>
    <div className="canvas-opening" role="status" aria-hidden={!opening}>
      <div>
        <BrandLockup />
        <span className="sr-only">Opening canvas…</span>
      </div>
    </div>
  </>
}

export function CanvasApp(props: Omit<VisitProps, 'visit' | 'navigate' | 'visitViews'>) {
  const [visit, navigate] = useState(() => readVisit(props.id, props.session?.user.id))
  const [visitViews] = useState(() => new Map<string, CanvasView>())
  return <CanvasVisit key={JSON.stringify([visit.id, visit.visitId, visit.user])} {...props}
    id={visit.id} visit={visit} navigate={navigate} visitViews={visitViews} />
}
