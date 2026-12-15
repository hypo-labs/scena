import { lazy, Suspense } from 'react'
import type { ComponentProps } from 'react'

const Editor = lazy(async () => ({ default: (await import('./canvas-app')).CanvasApp }))

export function CanvasApp(props: ComponentProps<typeof Editor>) {
  return <Suspense fallback={<p role="status">Opening canvas…</p>}><Editor key={JSON.stringify([props.id, props.session?.user.id])} {...props} /></Suspense>
}
