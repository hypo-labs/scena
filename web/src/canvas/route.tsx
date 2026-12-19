import { lazy, Suspense, useState } from 'react'
import type { ComponentProps } from 'react'
import { readVisit } from './canvas-history'
import type { CanvasView } from './canvas-history'

const Editor = lazy(async () => ({ default: (await import('./canvas-app')).CanvasApp }))

export function CanvasApp(props: Omit<ComponentProps<typeof Editor>, 'visit' | 'navigate' | 'visitViews'>) {
  const [visit, navigate] = useState(() => readVisit(props.id, props.session?.user.id))
  const [visitViews] = useState(() => new Map<string, CanvasView>())
  return <Suspense fallback={<p role="status">Opening canvas…</p>}>
    <Editor key={JSON.stringify([visit.id, visit.visitId, visit.user])} {...props} id={visit.id} visit={visit} navigate={navigate} visitViews={visitViews} />
  </Suspense>
}
