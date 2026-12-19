import { Check, ChevronDown, ChevronUp, Ellipsis, Lock, Plus, Search, X } from 'lucide-react'
import { Popover } from '@base-ui/react/popover'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { buttonClass } from '../ui/review-controls'
import { commandIds, commands, families, shortcutLabel, zoomCommands } from './tools'
import { beginToolDrag, draggableTool } from './tool-drag'
import { formatZoom } from './geometry'
import { useCanvasLanguage } from './canvas-language'
import type { Command, CommandControls, Tool, ToolFamily } from './tools'

type Position = 'bottom' | 'left' | 'right'
const preference = 'scena.canvas.dock'
const tablet = '(any-pointer: coarse)'

export function useDockPosition(hasParticipants = false) {
  const [position, setPosition] = useState<Position>(() => {
    try {
      const saved = localStorage.getItem(preference)
      if (saved === 'left' || saved === 'right') return saved
    } catch { /* Storage can be disabled. */ }
    return 'bottom'
  })
  const coarse = useMedia(tablet)
  const shortWithParticipants = useMedia('(max-width: 850px) and (max-height: 523px)') && hasParticipants
  return {
    position, allowed: coarse && !shortWithParticipants,
    setPosition(next: Position) {
      setPosition(next)
      try { localStorage.setItem(preference, next) } catch { /* Keep the session choice. */ }
    },
  }

}

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches)
  useLayoutEffect(() => {
    const media = matchMedia(query)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

const compactQuery = '(max-width: 599px), (max-height: 479px)'

function LockBadge() { return <Lock aria-hidden="true" className="canvas-tool-lock" /> }

export function CommandButton({ id, controls, label, locked, buttonRef }: {
  id: Command, controls: CommandControls, label?: boolean, locked?: boolean, buttonRef?: React.Ref<HTMLButtonElement>
}) {
  const { t } = useCanvasLanguage()
  const { label: rawName, icon: Icon } = commands[id]
  const name = t(rawName)
  const shortcut = shortcutLabel(id)
  return <button ref={buttonRef} type="button" className={buttonClass} data-command={id} aria-description={locked ? t("Keep tool selected") : undefined} aria-label={name} title={name + (shortcut ? ' (' + shortcut + ')' : '')}
    disabled={!controls.enabled(id)} draggable={controls.enabled(id) && draggableTool(id)} onDragStart={event => { if (draggableTool(id)) beginToolDrag(event, id) }} aria-pressed={controls.pressed(id)} onClick={event => controls.run(id, event.currentTarget)}>
    <Icon aria-hidden="true" />{label && <span>{name}</span>}{locked && <LockBadge />}
  </button>
}

type CommandGroup = { label: string, ids: readonly Command[], extra?: React.ReactNode }

export function CommandList({ ids, controls, choose, groups }: {
  ids: readonly Command[], controls: CommandControls, choose: (id: Command, opener: HTMLElement) => void, groups?: readonly CommandGroup[]
}) {
  const { t, dir } = useCanvasLanguage()
  return <div dir={dir} className="canvas-command-list" onKeyDown={moveCommandFocus}>
    {(groups ?? [{ label: '', ids }]).map(group => <div key={group.label} className={group.label ? 'canvas-command-section' : 'canvas-command-ungrouped'}>{group.label && <h3>{t(group.label)}</h3>}{group.ids.map(id => {
      const { label: rawLabel, icon: Icon } = commands[id]
      const label = t(rawLabel)
      const checked = controls.pressed(id)
      return <button key={id} type="button" className="canvas-command-row review-button" aria-label={label} disabled={!controls.enabled(id)} draggable={controls.enabled(id) && draggableTool(id)} onDragStart={event => { if (draggableTool(id)) beginToolDrag(event, id) }}
        aria-pressed={checked} onClick={event => choose(id, event.currentTarget)}>
        <Icon aria-hidden="true" /><span>{label}</span>
        {shortcutLabel(id) && <kbd>{shortcutLabel(id)}</kbd>}
        {checked && <Check aria-hidden="true" />}
      </button>
    })}{group.extra}</div>)}
  </div>
}

export function CommandChooser({ label, ids, controls, side = 'top', children, grid = false, disabled, active, groups, description, triggerRef, sheetLayout }: {
  label: string, ids: readonly Command[], controls: CommandControls, side?: 'top' | 'left' | 'right',
  children: React.ReactNode, grid?: boolean, disabled?: boolean, active?: boolean, groups?: readonly CommandGroup[],
  description?: string, triggerRef?: React.RefObject<HTMLButtonElement | null>, sheetLayout?: boolean,
}) {
  const { t, dir } = useCanvasLanguage()
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const localTrigger = useRef<HTMLButtonElement>(null)
  const trigger = triggerRef ?? localTrigger
  const sheet = useRef<HTMLDialogElement>(null)
  const mediaCompact = useMedia(compactQuery)
  const compact = sheetLayout ?? mediaCompact
  useLayoutEffect(() => {
    const dialog = sheet.current
    if (!compact || !open || !dialog) return
    dialog.showModal()
    const viewport = window.visualViewport
    const update = () => {
      if (!viewport) return
      dialog.style.setProperty('--sheet-height', `${viewport.height}px`)
      dialog.style.setProperty('--sheet-keyboard', `${Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)}px`)
    }
    update()
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    return () => { dialog.close(); viewport?.removeEventListener('resize', update); viewport?.removeEventListener('scroll', update) }
  }, [compact, open])

  useLayoutEffect(() => { if (disabled && open) setOpen(false) }, [disabled, open])

  function dismiss() {
    sheet.current?.close()
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  function choose(id: Command) {
    if (compact) dismiss()
    else setOpen(false)
    controls.run(id, trigger.current ?? undefined)
  }
  if (compact) return <>
    <button ref={trigger} type="button" className={buttonClass + ' canvas-chooser-trigger'} data-chooser={label} aria-label={t(label)} aria-description={description} title={t(label)}
      aria-haspopup="dialog" aria-expanded={open} disabled={disabled} data-active={active || undefined}
      onClick={() => { setExpanded(false); setOpen(true) }}>{children}</button>
    {open && createPortal(<dialog ref={sheet} className={'canvas-command-popup canvas-command-sheet' + (grid ? ' canvas-tool-grid' : '')}
      data-expanded={expanded || undefined} dir={dir} aria-label={t(label)}
      onCancel={event => { event.preventDefault(); dismiss() }}
      onClick={event => {
        if (event.target !== event.currentTarget) return
        const box = event.currentTarget.getBoundingClientRect()
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dismiss()
      }}>
      <header>
        <h2>{t(label)}</h2>
        <button type="button" className={buttonClass} aria-label={t(expanded ? 'Collapse tools' : 'Expand tools')}
          aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? <ChevronDown /> : <ChevronUp />}</button>
        <button type="button" className={buttonClass} aria-label={t("Close tools")} autoFocus onClick={dismiss}><X /></button>
      </header>
      <CommandList ids={ids} groups={groups} controls={controls} choose={choose} />
    </dialog>, document.body)}
  </>
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger ref={trigger} className={buttonClass + ' canvas-chooser-trigger'} data-chooser={label} aria-label={t(label)} aria-description={description} title={t(label)}
      disabled={disabled} data-active={active || undefined}>{children}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side={side} sideOffset={10} className="canvas-command-positioner">
        <Popover.Popup className={'canvas-command-popup' + (grid ? ' canvas-tool-grid' : '')} dir={dir} aria-label={t(label)}>
          <h2>{t(label)}</h2>
          <CommandList ids={ids} groups={groups} controls={controls} choose={choose} />
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
}

const compactDrawing: Command[] = ['text', 'note', 'arrow', 'line', 'connection']
const presets = ['fit', 'zoomSelection', ...zoomCommands.filter(id => id !== 'fit' && id !== 'zoomSelection')] as Command[]
type Layout = 'full' | 'medium' | 'short' | 'stacked' | 'compact' | 'compact-tight' | 'compact-zoom' | 'compact-small' | 'compact-minimal'

function Divider() { return <div className="canvas-divider" aria-hidden="true" /> }

function ZoomLabel({ zoom }: { zoom: number }) {
  return <span className="canvas-zoom-percent" dir="ltr">
    <span>{formatZoom(zoom)}</span>
    {['0.005%', '0.0099%', '0.99%', '100%', '3000%'].map(value => <span key={value} aria-hidden="true" className="canvas-zoom-sample" data-value={value} />)}
  </span>
}

// Each probe uses the same button, group and separator dimensions as the dock.
// Its intrinsic width is independent of the active tool and the current layout.
function DockMeasurements({ probe }: { probe: React.RefObject<HTMLDivElement | null> }) {
  function cells(count: number) { return Array.from({ length: count }, (_, i) => <span key={i} className="canvas-dock-cell" />) }
  const toolRow = <><div className="canvas-dock-group">{cells(2)}</div><Divider />
    <div className="canvas-dock-group">{Array.from({ length: 4 }, (_, i) => <span key={i} className="canvas-dock-family-cell" />)}</div><Divider /><div className="canvas-dock-group">{cells(2)}</div></>
  function auxiliary(steps: boolean, fit: boolean, threads: boolean) {
    return <><div className="canvas-dock-group">{cells(2)}</div><Divider />
      <div className="canvas-dock-group canvas-dock-camera">{steps && cells(1)}<ZoomLabel zoom={1} />{cells(Number(steps) + Number(fit))}</div>
      {threads && <><Divider /><div className="canvas-dock-group">{cells(2)}</div></>}</>
  }
  return <div ref={probe} className="canvas-dock-measure" aria-hidden="true" inert>
    {[['full', true, true], ['medium', false, true], ['short', false, false]].map(([name, steps, fit]) =>
      <div key={String(name)} data-measure={name} className="canvas-dock-row">{toolRow}<Divider />{auxiliary(!!steps, !!fit, true)}</div>)}
    <div data-measure="tools" className="canvas-dock-row">{toolRow}</div>
    <div data-measure="auxiliary" className="canvas-dock-row">{auxiliary(true, true, true)}</div>
    <div data-measure="compact" className="canvas-dock-row canvas-compact-history">{auxiliary(true, true, false)}<Divider /></div>
  </div>
}

function moveCommandFocus(event: React.KeyboardEvent<HTMLElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  if (!(event.target instanceof HTMLButtonElement)) return
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  const index = buttons.indexOf(event.target)
  if (index < 0) return
  const current = event.target.getBoundingClientRect()
  const center = (box: DOMRect) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
  const origin = center(current)
  const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight'
  const sign = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1
  const next = event.key === 'Home' ? buttons[0] : event.key === 'End' ? buttons.at(-1) : buttons
    .filter(button => button !== event.target).map(button => {
      const point = center(button.getBoundingClientRect())
      const primary = sign * (horizontal ? point.x - origin.x : point.y - origin.y)
      const secondary = Math.abs(horizontal ? point.y - origin.y : point.x - origin.x)
      return { button, primary, score: primary + secondary * 4 }
    }).filter(item => item.primary > 1).sort((a, b) => a.score - b.score)[0]?.button
  event.preventDefault()
  event.stopPropagation()
  const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
  const step = horizontal && rtl ? -sign : sign
  ;(next ?? buttons[(index + step + buttons.length) % buttons.length])?.focus()
}

export function CanvasDock({ tool, controls, dock, remembered, zoom, inboxButton, onReady }: {
  tool: Tool, controls: CommandControls, dock: ReturnType<typeof useDockPosition>, remembered: Record<ToolFamily, Tool>,
  zoom: number, inboxButton: React.RefObject<HTMLButtonElement | null>, onReady: () => void,
}) {
  const { t, dir, locale } = useCanvasLanguage()
  const coarse = useMedia(tablet)
  const area = useRef<HTMLDivElement>(null)
  const probe = useRef<HTMLDivElement>(null)
  const bottom = useRef<HTMLElement>(null)
  const rail = useRef<HTMLElement>(null)
  const focusedTool = useRef<HTMLButtonElement>(null)
  const [layout, setLayout] = useState<Layout>('compact')
  const measuredLayout = useRef<Layout>(layout)
  const compact = layout.startsWith('compact')
  const position = compact || !dock.allowed ? 'bottom' : dock.position
  const side = position === 'bottom' ? 'top' : position === 'left' ? 'right' : 'left'
  useLayoutEffect(() => {
    const element = area.current, measurements = probe.current
    if (!element || !measurements) return
    const app = element.parentElement!
    const viewport = window.visualViewport
    function update() {
      const keyboard = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0
      const visualLeft = viewport?.offsetLeft ?? 0
      const visualTop = viewport?.offsetTop ?? 0
      const visualRight = Math.max(0, window.innerWidth - visualLeft - (viewport?.width ?? window.innerWidth))
      element!.style.setProperty('--dock-keyboard', `${keyboard}px`)
      element!.style.setProperty('--dock-visual-left', `${visualLeft}px`)
      element!.style.setProperty('--dock-visual-right', `${visualRight}px`)
      element!.style.setProperty('--dock-visual-top', `${visualTop}px`)
      const width = element!.clientWidth
      const safeBottom = parseFloat(getComputedStyle(app).getPropertyValue('--canvas-safe-bottom')) || 0
      const height = Math.min(viewport?.height ?? window.innerHeight, app.clientHeight) -
        Math.max(0, element!.getBoundingClientRect().top - visualTop) - Math.max(0, safeBottom - keyboard)
      const measure = (name: string) => measurements!.querySelector<HTMLElement>(`[data-measure="${name}"]`)!.getBoundingClientRect().width
      const compactWidth = Math.max(300, measure('compact'))
      const compactLayout: Layout = width >= compactWidth ? 'compact' : width >= compactWidth - 16 ? 'compact-tight' : width >= 266 ? 'compact-zoom' : width >= 240 ? 'compact-small' : 'compact-minimal'
      const next = width + 16 < 600 || height < 480 ? compactLayout :
        measure('full') <= width ? 'full' : measure('medium') <= width ? 'medium' : measure('short') <= width ? 'short' :
          Math.max(measure('tools'), measure('auxiliary')) <= width ? 'stacked' : compactLayout
      measuredLayout.current = next
      setLayout(next)
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    for (const row of measurements.children) observer.observe(row)
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    document.fonts.addEventListener('loadingdone', update)
    update()
    return () => { observer.disconnect(); viewport?.removeEventListener('resize', update); viewport?.removeEventListener('scroll', update); document.fonts.removeEventListener('loadingdone', update) }
  }, [coarse, dir, locale])
  useLayoutEffect(() => {
    const element = bottom.current
    const wrapper = area.current
    const app = wrapper?.parentElement
    if (!element || !app || !wrapper) return
    const update = () => {
      const keyboard = Math.max(0, window.innerHeight - (window.visualViewport?.height ?? window.innerHeight) - (window.visualViewport?.offsetTop ?? 0))
      app.style.setProperty('--canvas-dock-height', `${element.offsetHeight}px`)
      app.style.setProperty('--canvas-dock-clearance', `${element.offsetHeight + keyboard + 12}px`)
      const appBox = app.getBoundingClientRect()
      const railBox = rail.current?.getBoundingClientRect()
      const left = position === 'left' && railBox?.width ? railBox.right - appBox.left + 10 : 0
      const right = position === 'right' && railBox?.width ? appBox.right - railBox.left + 10 : 0
      app.style.setProperty('--canvas-rail-left', `${left}px`)
      app.style.setProperty('--canvas-rail-right', `${right}px`)
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    observer.observe(wrapper)
    if (rail.current) observer.observe(rail.current)
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    update()
    if (layout === measuredLayout.current) onReady()
    return () => { observer.disconnect(); window.visualViewport?.removeEventListener('resize', update); window.visualViewport?.removeEventListener('scroll', update); app.style.removeProperty('--canvas-dock-clearance'); app.style.removeProperty('--canvas-rail-left'); app.style.removeProperty('--canvas-rail-right') }
  }, [layout, position, onReady])
  const locked = !!controls.pressed('lockTool')
  useLayoutEffect(() => {
    const previous = focusedTool.current
    if (previous && !previous.isConnected && document.activeElement === document.body) {
      const replacement = [...area.current!.querySelectorAll<HTMLButtonElement>('.canvas-dock button:not(:disabled)')].find(button =>
        previous.dataset.command ? previous.dataset.command === button.dataset.command : previous.dataset.chooser === button.dataset.chooser)
      const fallback = replacement ?? area.current?.querySelector<HTMLButtonElement>('[data-chooser="More tools"]')
      fallback?.focus({ preventScroll: true })
    }
    for (const toolbar of [bottom.current, rail.current]) {
      if (!toolbar) continue
      const buttons = [...toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
      const current = buttons.find(button => button === document.activeElement) ?? buttons.find(button => button.tabIndex === 0) ?? buttons[0]
      for (const button of buttons) button.tabIndex = button === current ? 0 : -1
    }
  }, [layout, position, tool, controls])
  useLayoutEffect(() => {
    rail.current?.querySelector<HTMLElement>('[aria-pressed="true"], [data-active="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [layout, position, tool])
  function focusToolbar(event: React.FocusEvent<HTMLElement>) {
    if (!(event.target instanceof HTMLButtonElement) || !event.currentTarget.contains(event.target)) return
    focusedTool.current = event.target
    for (const button of event.currentTarget.querySelectorAll<HTMLButtonElement>('button')) button.tabIndex = button === event.target ? 0 : -1
    if (position !== 'bottom') event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const activeOptions = (['styleNext', 'lockTool'] as Command[]).filter(controls.enabled)
  function family(id: ToolFamily) {
    const { label, tools } = families[id]
    const current = controls.enabled(remembered[id]) ? remembered[id] : tools.find(controls.enabled) ?? remembered[id]
    const Icon = commands[current].icon
    const active = tools.includes(tool)
    const split = !coarse && !compact
    const options = active ? activeOptions : []
    const finger = id === 'draw' && coarse && controls.enabled('finger')
    const groups = options.length || finger ? [{ label: '', ids: tools }, ...(options.length ? [{ label: 'Active tool', ids: options }] : []), ...(finger ? [{ label: 'Touch', ids: ['finger'] as Command[] }] : [])] : undefined
    return <div className="canvas-dock-family" data-active={active || undefined}>
      {split && <CommandButton id={current} controls={controls} locked={active && locked} />}
      <CommandChooser label={label + ' tools'} ids={tools} controls={controls} side={side} sheetLayout={compact}
        groups={groups} grid disabled={!tools.some(controls.enabled)} active={active}
        description={t(commands[current].label) + (active && locked ? ' · ' + t('Keep tool selected') : '')}>
        {!split && <Icon aria-hidden="true" />}
        <ChevronDown className="canvas-dock-chevron" aria-hidden="true" />
        {!split && active && locked && <LockBadge />}
      </CommandChooser>
    </div>
  }
  const small = layout === 'compact-small' || layout === 'compact-minimal'
  const hiddenDrawing = compact ? [...compactDrawing, ...(small ? families.shapes.tools : [])] : []
  const hiddenInsert = hiddenDrawing.includes(tool)
  const hiddenMore = compact && ['hand', 'lasso'].includes(tool)
  const InsertIcon = hiddenInsert ? commands[tool].icon : Plus
  const MoreIcon = hiddenMore ? commands[tool].icon : Ellipsis
  const insertGroups: CommandGroup[] = [
    ...(compact ? [{ label: 'Drawing', ids: hiddenDrawing }] : []),
    ...(hiddenInsert && activeOptions.length ? [{ label: 'Active tool', ids: activeOptions }] : []),
    { label: 'Canvas content', ids: ['artifact', 'image', 'embed', 'library'] },
    { label: 'Presentation', ids: ['addSlide'] },
    { label: 'Generate', ids: ['mermaid', 'chart', 'generateDiagram', 'wireframeToCode'] },
    { label: 'Files', ids: ['importDrawing', 'exportDrawing', 'pastePlain'] },
  ]
  const moreGroups: CommandGroup[] = [
    { label: 'Quick access', ids: compact ? ['threads', 'palette'] : ['palette'] },
    { label: 'Tools', ids: [...(coarse && controls.enabled('finger') ? ['finger' as const] : []), 'hand', 'lasso', ...activeOptions],
      extra: dock.allowed && !compact && <label className="canvas-dock-position"><span>{t('Toolbar position')}</span>
        <select aria-label={t('Toolbar position')} value={dock.position} onChange={event => dock.setPosition(event.target.value as Position)}>
          <option value="bottom">{t('Bottom')}</option><option value="left">{t('Left')}</option><option value="right">{t('Right')}</option>
        </select></label> },
    ...(compact ? [{ label: 'History', ids: ['undo', 'redo'] as Command[] }] : []),
    { label: 'Navigate', ids: ['search', 'objects', 'minimap', ...(compact ? presets : [])] },
    { label: 'View', ids: ['grid', 'snap', 'preferences', 'viewMode', 'zen'] },
    { label: 'Help', ids: ['shortcuts'] },
    { label: 'Board', ids: ['selectAll', 'lockAll', 'unlockAll', 'clearDrawing'] },
  ]
  const insert = insertGroups.flatMap(group => group.ids)
  const more = moreGroups.flatMap(group => group.ids)
  const moreButton = <CommandChooser label="More tools" ids={more} groups={moreGroups} controls={controls} active={hiddenMore || compact && !!controls.pressed('threads')}
    description={hiddenMore ? t(commands[tool].label) : compact && controls.pressed('threads') ? t('Threads') : undefined}
    triggerRef={compact ? inboxButton : undefined} sheetLayout={compact}><MoreIcon aria-hidden="true" /></CommandChooser>
  const showSteps = layout !== 'medium' && layout !== 'short' && layout !== 'compact-zoom' && layout !== 'compact-small' && layout !== 'compact-minimal'
  const showFit = layout !== 'short' && !small
  const steps = position !== 'bottom' || showSteps
  const fit = position !== 'bottom' || showFit
  const tools = <div className="canvas-dock-row canvas-dock-tools" role="group" aria-label={t('Drawing tools')}>
    <div className="canvas-dock-group"><CommandButton id="select" controls={controls} />{!compact && <CommandButton id="hand" controls={controls} />}</div>
    {!compact && <Divider />}
    <div className="canvas-dock-group">{family('draw')}{!small && family('shapes')}{!compact && <>{family('connectors')}{family('text')}</>}</div>
    {!compact && <Divider />}
    <div className="canvas-dock-group"><CommandChooser label="Insert" ids={insert} groups={insertGroups} controls={controls} side={side} active={hiddenInsert} disabled={!insert.some(controls.enabled)} sheetLayout={compact}
      description={hiddenInsert ? t(commands[tool].label) + (locked ? ' · ' + t('Keep tool selected') : '') : undefined}>
      <InsertIcon aria-hidden="true" />{hiddenInsert && locked && <LockBadge />}
    </CommandChooser><CommandButton id="thread" controls={controls} />{compact && moreButton}</div>
  </div>
  const history = <div className="canvas-dock-group"><CommandButton id="undo" controls={controls} /><CommandButton id="redo" controls={controls} /></div>
  const camera = <div className="canvas-dock-group canvas-dock-camera">
    {steps && <CommandButton id="zoomOut" controls={controls} />}
    <CommandChooser label="Zoom presets" ids={[...(!steps ? ['zoomOut', 'zoomIn'] as Command[] : []), ...presets]} controls={controls} description={formatZoom(zoom)} sheetLayout={compact}><ZoomLabel zoom={zoom} /></CommandChooser>
    {steps && <CommandButton id="zoomIn" controls={controls} />}{compact && <Divider />}{fit && <CommandButton id="fit" controls={controls} />}
  </div>
  const access = !compact && <div className="canvas-dock-group"><CommandButton id="threads" controls={controls} buttonRef={inboxButton} />{moreButton}</div>
  const stacked = compact || layout === 'stacked'
  return <div ref={area} className="canvas-dock-area" dir={dir} data-coarse={coarse || undefined} data-layout={layout} data-side={position}>
    <DockMeasurements probe={probe} />
    {position !== 'bottom' && <nav ref={rail} className="canvas-dock canvas-dock-rail" data-position={position} aria-label={t('Canvas tools')} onKeyDown={moveCommandFocus} onFocus={focusToolbar}><div role="toolbar" aria-orientation="vertical" aria-label={t("Canvas tools")}>{tools}</div></nav>}
    <nav ref={bottom} className="canvas-dock canvas-dock-bottom" data-position="bottom" data-compact={compact || undefined} data-layout={layout} aria-label={t(position === 'bottom' ? 'Canvas tools' : 'View controls')} onKeyDown={moveCommandFocus} onFocus={focusToolbar}>
      <div role="toolbar" aria-label={t(position === 'bottom' ? 'Canvas tools' : 'View controls')}>
        <div className="canvas-dock-row canvas-dock-history" role="group" aria-label={t('View controls')}>
          {history}<Divider />{!stacked && position === 'bottom' && <>{tools}<Divider /></>}{camera}{access && <><Divider />{access}</>}
        </div>
        {stacked && position === 'bottom' && tools}
      </div>
    </nav>
  </div>
}

export function CommandPalette({ controls, close, opener, help }: {
  controls: CommandControls, close: () => void, opener?: HTMLElement, help?: boolean
}) {
  const { t, dir } = useCanvasLanguage()
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const matches = commandIds.filter(id => id !== 'palette' && (help ? !!shortcutLabel(id) : controls.enabled(id)) &&
    (commands[id].label + ' ' + t(commands[id].label) + ' ' + (shortcutLabel(id) ?? '')).toLowerCase().includes(query.toLowerCase()))
  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { element?.close() }
  }, [opener])

  function dismiss() {
    dialog.current?.close()
    close()
    if (opener?.isConnected) opener.focus({ preventScroll: true })
  }

  function choose(id: Command) {
    dismiss()
    controls.run(id, opener)
  }
  return <dialog ref={dialog} className="canvas-command-palette canvas-command-popup" dir={dir} aria-label={t(help ? 'Keyboard shortcuts' : 'Command palette')}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }
    }}
    onCancel={event => { event.preventDefault(); dismiss() }} onClick={event => {
      if (event.target === event.currentTarget) dismiss()
    }}>
    <label className="canvas-command-search">
      <Search aria-hidden="true" />
      <input autoFocus type="search" aria-label={t("Search commands")} placeholder={t("Search commands…")} value={query}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter') {
            const selected = matches.find(controls.enabled)
            if (selected) { event.preventDefault(); choose(selected) }
          }
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            dialog.current?.querySelector<HTMLButtonElement>('.canvas-command-row')?.focus()
          }
        }} />
    </label>
    {matches.length ? <CommandList ids={matches} controls={controls} choose={choose} /> : <p>{t("No matching commands")}</p>}
  </dialog>
}
