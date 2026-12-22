import { Popover } from '@base-ui/react/popover'
import { ArrowLeft, Check, ChevronDown, ChevronRight, Layers } from 'lucide-react'
import { useBrand } from '../ui/brand'
import type { CanvasVisit } from './canvas-history'

export function CanvasPath({ parents, title, open }: {
  parents: CanvasVisit['parents'], title: string, open: (id: string) => void
}) {
  const brandName = useBrand()?.name ?? 'Scena'
  const parent = parents.at(-1)
  if (!parent) return <h1 title={title}>{title}</h1>

  const back = 'Back to ' + parent.title
  const depth = parents.length + 1
  return <nav aria-label="Canvas path" className="canvas-path">
    <button type="button" className="review-button grid size-11 shrink-0 place-items-center rounded-control"
      aria-label={back} title={back} onClick={() => open(parent.id)}>
      <ArrowLeft aria-hidden="true" size={21} />
    </button>
    {parents.slice(-2).map(level => <div key={level.id} className="canvas-ancestor">
      <button type="button" title={level.title} className="review-button h-11 min-w-11 truncate rounded-control px-2 text-sm text-muted"
        onClick={() => open(level.id)}>{level.title}</button>
      <ChevronRight aria-hidden="true" className="shrink-0 text-muted" size={14} />
    </div>)}
    <h1 title={title} aria-current="page">{title}</h1>
    <Popover.Root>
      <Popover.Trigger aria-label="Canvas levels" title={`Canvas levels · Level ${depth}`}
        className="review-button flex h-11 shrink-0 items-center justify-center gap-1 rounded-control px-2 text-sm font-semibold tabular-nums">
        <Layers aria-hidden="true" size={16} />{depth}<ChevronDown aria-hidden="true" size={14} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner data-ui sideOffset={6} align="start" className="z-20">
          <Popover.Popup role="dialog" aria-label="Canvas levels"
            className="w-[min(20rem,calc(100vw-16px))] rounded-surface border border-solid border-border bg-panel p-1 text-sm text-ink shadow-lift">
            <div className="px-3 py-2 text-xs font-semibold text-muted">Canvas levels</div>
            <div className="max-h-[min(60dvh,28rem)] overflow-y-auto overscroll-contain">
              {parents.map((level, index) => <button type="button" key={level.id}
                className="review-button flex min-h-11 w-full items-center gap-3 rounded-control px-3 py-2 text-left"
                onClick={() => open(level.id)}>
                <span aria-hidden="true" className="min-w-4 text-center tabular-nums text-muted">{index + 1}</span>
                <span className="[overflow-wrap:anywhere]">{level.title}</span>
              </button>)}
              <div aria-current="page" className="flex min-h-11 items-center gap-3 rounded-control bg-active px-3 py-2 font-semibold">
                <span aria-hidden="true" className="min-w-4 text-center tabular-nums">{depth}</span>
                <span className="[overflow-wrap:anywhere]">{title}</span>
                <Check aria-hidden="true" className="ms-auto shrink-0" size={16} />
              </div>
            </div>
            <a href="/" className="canvas-path-catalog min-h-11 items-center px-3 text-muted [overflow-wrap:anywhere]">{brandName} catalog</a>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </nav>
}
