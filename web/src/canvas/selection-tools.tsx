import { Popover } from '@base-ui/react/popover'
import { useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { useCanvasLanguage } from './canvas-language'
import { CommandButton } from './canvas-dock'
import type { Command, CommandControls } from './tools'
import { AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart,
  AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, PaintBucket,
  ChevronDown, SquareDashed, Star, BookOpenText } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import { movingObjects } from './structure'
import { alignObjects, arrangementCount } from './arrangement'
import type { CanvasObject } from './model'
import { AppearanceInspector, ColorField, GeometryInspector } from './appearance-inspector'

const widths = [[1, 'Thin'], [2.5, 'Medium'], [5, 'Thick']] as const

const axes = [
  ['x', 0, 'Align left', AlignHorizontalJustifyStart], ['x', .5, 'Align centers horizontally', AlignHorizontalJustifyCenter],
  ['x', 1, 'Align right', AlignHorizontalJustifyEnd], ['y', 0, 'Align top', AlignVerticalJustifyStart],
  ['y', .5, 'Align centers vertically', AlignVerticalJustifyCenter], ['y', 1, 'Align bottom', AlignVerticalJustifyEnd],
] as const

export function ShapeLabelReader({ labels }: { labels: CanvasObject[] }) {
  const trigger = labels.length === 1 ? 'Read label' : 'Read labels'
  return <Popover.Root>
    <Popover.Trigger className={buttonClass} aria-label={trigger} title={trigger}>
      <BookOpenText aria-hidden="true" />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner data-ui sideOffset={6} className="z-20">
        <Popover.Popup role="dialog" aria-label={labels.length === 1 ? 'Shape label' : 'Shape labels'}
          className="w-[min(20rem,calc(100vw-16px))] rounded-surface border border-solid border-border bg-panel text-sm text-ink shadow-lift">
          <div tabIndex={0} className="grid max-h-[min(60dvh,28rem)] gap-3 overflow-y-auto overscroll-contain p-3 select-text">
            {labels.map(label => <p key={label.id} className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{label.text}</p>)}
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
}

export function SelectionTools({ ids, objects, update, coverLocked, section }: {
  section: 'style' | 'arrange',
  coverLocked?: boolean
  ids: string[], objects: Map<string, CanvasObject>, update: (objects: CanvasObject[]) => void
}) {
  const roots = movingObjects(ids, objects)
  const items = ids.flatMap(id => objects.get(id) ?? [])
  const artifact = items.length === 1 && items[0]?.kind === 'artifact' ? items[0] : undefined
  const coverLabel = coverLocked ? 'You need access to the current cover to change it' :
    artifact?.cover ? 'Reset canvas cover' : 'Set as canvas cover'
  const colored = items.filter(item => !['artifact', 'canvas', 'frame', 'image', 'embed', 'thread'].includes(item.kind))
  const marks = colored.filter(item => item.kind !== 'note' && item.kind !== 'text')
  const shapes = marks.filter(item => ['ellipse', 'rect', 'diamond'].includes(item.kind))
  const strokes = marks.filter(item => item.kind !== 'draw')
  const text = colored.filter(item => item.kind === 'text' || item.kind === 'note')
  const representative = colored[0]
  const samples = [...objects.values()].flatMap(item => [item.color, item.style?.background, item.style?.text_color].filter((value): value is string => !!value))
  const stroke = marks[0]?.stroke ?? 2.5
  const fontSize = text[0]?.font_size ?? 18
  const fill = shapes[0]?.filled ?? false
  const dashed = strokes[0]?.dashed ?? false
  const alignable = arrangementCount(ids, objects) > 1

  if (section === 'arrange') return <>
    <GeometryInspector items={roots} objects={objects} update={update}/>
    {alignable && <div className="canvas-inspector-section">
      <h3>Alignment</h3>
      <div className="canvas-inspector-options">
        {axes.map(([axis, fraction, label, Icon]) => <button className={buttonClass} key={label} type="button" aria-label={label}
          title={label} onClick={() => update(alignObjects(ids, objects, axis, fraction))}><Icon /></button>)}
      </div>
    </div>}
  </>

  return <>
    {artifact && <button className={buttonClass} type="button" aria-label={coverLabel} title={coverLabel}
      disabled={coverLocked} aria-pressed={!!artifact.cover} onClick={() => {
        const changes: CanvasObject[] = [...objects.values()].filter(item => item.cover).map(item => ({ ...item, cover: undefined }))
        if (!artifact.cover) changes.push({ ...artifact, cover: true })
        update(changes)
      }}><Star fill={artifact.cover ? 'currentColor' : 'none'} /><span>{coverLabel}</span></button>}
    {representative && <section className="canvas-inspector-section"><h3>{representative.kind === 'note' ? 'Sticky note' : 'Ink'}</h3><ColorField samples={samples} name={representative.kind === 'note' ? 'Sticky note' : 'Stroke'} inputName={representative.kind === 'note' ? 'Sticky note color' : 'Color'} value={colored.every(item => item.color === representative.color) ? representative.color ?? (representative.kind === 'note' ? '#ffcf4a' : '#593628') : undefined} change={value => update(colored.map(item => ({ ...item, color: value })))} /></section>}
    {!!marks.length && <label className="canvas-inspector-field" title={`Stroke width · ${widths.find(([n]) => n === stroke)?.[1] ?? stroke}`}>
      <span>Stroke width</span><span className="canvas-style-choice"><svg aria-hidden="true" width="18" height="10" viewBox="0 0 18 10">
        <path d="M3 5H15" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" />
      </svg>
      <ChevronDown aria-hidden="true" size={11} />
      <select aria-label="Stroke width" value={stroke}
        onChange={event => update(marks.map(item => ({ ...item, stroke: Number(event.target.value) })))}>
        {widths.map(([n, label]) => <option key={n} value={n}>{label}</option>)}
      </select></span>
    </label>}
    {!!text.length && <label className="canvas-inspector-field" title={`Font size · ${fontSize} px`}>
      <span>Font size</span><span className="canvas-style-choice"><span aria-hidden="true">{fontSize}</span>
      <ChevronDown aria-hidden="true" size={11} />
      <select aria-label="Font size" value={fontSize}
        onChange={event => update(text.map(item => ({ ...item, font_size: Number(event.target.value) })))}>
        {[14, 18, 24, 32, 48].map(size => <option value={size} key={size}>{size} px</option>)}
      </select></span>
    </label>}
    {!!shapes.length && <button className={buttonClass} type="button" aria-label="Fill shape" title="Fill shape" aria-pressed={fill}
      onClick={() => update(shapes.map(item => ({ ...item, filled: !fill })))}><PaintBucket /><span>Fill shape</span></button>}
    {!!strokes.length && <button className={buttonClass} type="button" aria-label="Dashed stroke" title="Dashed stroke" aria-pressed={dashed}
      onClick={() => update(strokes.map(item => ({ ...item, dashed: !dashed })))}><SquareDashed /><span>Dashed stroke</span></button>}
    <AppearanceInspector items={items} update={update} samples={samples}/>
  </>
}

export function SelectionInspector({ section, close, controls, children, creation }: {
  section: 'style' | 'arrange', close: () => void, controls: CommandControls, children: ReactNode, creation?: boolean
}) {
  const { t, dir } = useCanvasLanguage()
  const panel = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!panel.current?.contains(document.activeElement)) closeButton.current?.focus({ preventScroll: true })
  }, [section, creation])
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const resize = () => {
      panel.current?.style.setProperty('--inspector-keyboard', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px')
      panel.current?.style.setProperty('--inspector-height', viewport.height * .6 + 'px')
    }
    resize()
    viewport.addEventListener('resize', resize)
    viewport.addEventListener('scroll', resize)
    return () => { viewport.removeEventListener('resize', resize); viewport.removeEventListener('scroll', resize) }
  }, [])
  const arrange: Command[] = ['group', 'ungroup', 'wrap', 'rename', 'closePath', 'openPath', 'bindText', 'unbindText', 'cropImage', 'objectLink', 'duplicate', 'delete']
  return <section ref={panel} className="canvas-panel canvas-inspector" aria-label={t(creation ? "Next drawing style" : "Selection inspector")} dir={dir}>
    <header>
      <div role="group" aria-label={t("Inspector section")}>
        {creation ? <CommandButton id="styleNext" controls={controls} label /> : <><CommandButton id="style" controls={controls} label />
        <CommandButton id="arrange" controls={controls} label /></>}
      </div>
      <button ref={closeButton} type="button" aria-label={t("Close inspector")} className={buttonClass} onClick={close}><X aria-hidden="true" /></button>
    </header>
    <div className="canvas-inspector-body">
      {children}
      {section === 'arrange' && arrange.filter(controls.enabled).map(id => <CommandButton key={id} id={id} controls={controls} label />)}
    </div>
  </section>
}
