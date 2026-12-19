import { Check, ChevronDown, ChevronUp, Ellipsis, PanelBottom, PanelLeft, PanelRight, Plus, Search, X } from 'lucide-react'
import { Popover } from '@base-ui/react/popover'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { buttonClass } from '../ui/review-controls'
import { commandIds, commands, families, shortcutLabel, viewCommands, zoomCommands } from './tools'
import { beginToolDrag, draggableTool } from './tool-drag'
import { useCanvasLanguage } from './canvas-language'
import type { Command, CommandControls, Tool, ToolFamily } from './tools'

type Position = 'bottom' | 'left' | 'right'
const preference = 'scena.canvas.dock'
const tablet = '(any-pointer: coarse) and (min-width: 600px) and (min-height: 480px)'

export function useDockPosition(hasParticipants = false) {
  const [position, setPosition] = useState<Position>(() => {
    try {
      const saved = localStorage.getItem(preference)
      if (saved === 'left' || saved === 'right') return saved
    } catch { /* Storage can be disabled. */ }
    return 'bottom'
  })
  const [wide, setWide] = useState(() => matchMedia(tablet).matches)
  const shortWithParticipants = useMedia('(max-width: 850px) and (max-height: 523px)') && hasParticipants
  useLayoutEffect(() => {
    const query = matchMedia(tablet)
    const update = () => setWide(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  const Icon = position === 'bottom' ? PanelBottom : position === 'left' ? PanelLeft : PanelRight
  return {
    position: wide && !shortWithParticipants ? position : 'bottom' as const,
    control: wide && !shortWithParticipants && <label className="canvas-dock-position" title="Toolbar position">
      <Icon aria-hidden="true" />
      <select aria-label="Toolbar position" value={position} onChange={event => {
        const next = event.target.value as Position
        setPosition(next)
        try { localStorage.setItem(preference, next) } catch { /* Keep the session choice. */ }
      }}>
        <option value="bottom">Bottom</option>
        <option value="left">Left</option>
        <option value="right">Right</option>
      </select>
    </label>,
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

export function CommandButton({ id, controls, label }: { id: Command, controls: CommandControls, label?: boolean }) {
  const { t } = useCanvasLanguage()
  const { label: rawName, icon: Icon } = commands[id]
  const name = t(rawName)
  const shortcut = shortcutLabel(id)
  return <button type="button" className={buttonClass} data-command={id} aria-label={name} title={name + (shortcut ? ' (' + shortcut + ')' : '')}
    disabled={!controls.enabled(id)} draggable={controls.enabled(id) && draggableTool(id)} onDragStart={event => { if (draggableTool(id)) beginToolDrag(event, id) }} aria-pressed={controls.pressed(id)} onClick={event => controls.run(id, event.currentTarget)}>
    <Icon aria-hidden="true" />{label && <span>{name}</span>}
  </button>
}

export function CommandList({ ids, controls, choose, groups }: {
  ids: readonly Command[], controls: CommandControls, choose: (id: Command, opener: HTMLElement) => void, groups?: readonly { label: string, ids: readonly Command[] }[]
}) {
  const { t, dir } = useCanvasLanguage()
  return <div dir={dir} className="canvas-command-list" onKeyDown={event => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (index < 0 || !buttons.length) return
    const grid = !!event.currentTarget.closest('.canvas-tool-grid')
    const step = event.key === 'ArrowDown' ? (grid ? 2 : 1) : event.key === 'ArrowUp' ? (grid ? -2 : -1) :
      event.key === 'ArrowRight' ? 1 : -1
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
      (index + step + buttons.length) % buttons.length
    event.preventDefault()
    event.stopPropagation()
    buttons[next]?.focus()
  }}>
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
    })}</div>)}
  </div>
}

export function CommandChooser({ label, ids, controls, side = 'top', children, grid = false, disabled, active, groups }: {
  label: string, ids: readonly Command[], controls: CommandControls, side?: 'top' | 'left' | 'right',
  children: React.ReactNode, grid?: boolean, disabled?: boolean, active?: boolean, groups?: readonly { label: string, ids: readonly Command[] }[],
}) {
  const { t, dir } = useCanvasLanguage()
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const sheet = useRef<HTMLDialogElement>(null)
  const compact = useMedia(compactQuery)
  useLayoutEffect(() => {
    const dialog = sheet.current
    if (!compact || !open || !dialog) return
    dialog.showModal()
    return () => { dialog.close() }
  }, [compact, open])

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
    <button ref={trigger} type="button" className={buttonClass + ' canvas-chooser-trigger'} data-chooser={label} aria-label={t(label)} title={t(label)}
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
    <Popover.Trigger ref={trigger} className={buttonClass + ' canvas-chooser-trigger'} data-chooser={label} aria-label={t(label)} title={t(label)}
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

export function CanvasDock({ tool, controls, position, remembered }: {
  tool: Tool, controls: CommandControls, position: Position, remembered: Record<ToolFamily, Tool>,
}) {
  const { t } = useCanvasLanguage()
  const compact = useMedia(compactQuery)
  const coarse = useMedia('(any-pointer: coarse)')
  const side = position === 'bottom' ? 'top' : position === 'left' ? 'right' : 'left'
  function family(id: ToolFamily) {
    const { label, tools } = families[id]
    const current = remembered[id]
    const Icon = commands[current].icon
    const active = tools.includes(tool)
    const disabled = !tools.some(controls.enabled)
    return <div className="canvas-dock-family" data-active={active || undefined}>
      {!coarse && !compact && <CommandButton id={current} controls={controls} />}
      <CommandChooser label={label + ' tools'} ids={tools} controls={controls} side={side}
        grid disabled={disabled} active={active}>
        {(coarse || compact) && <Icon aria-hidden="true" />}
        <ChevronDown className="canvas-dock-chevron" aria-hidden="true" />
      </CommandChooser>
    </div>
  }

  const insertGroups: { label: string, ids: Command[] }[] = [
    ...(compact ? [{ label: 'Drawing', ids: ['text', 'note', 'arrow', 'line', 'connection'] as Command[] }] : []),
    { label: 'Canvas content', ids: ['artifact', 'image', 'embed', 'library'] },
    { label: 'Generate', ids: ['mermaid', 'chart', 'generateDiagram', 'wireframeToCode'] },
    { label: 'Files', ids: ['importDrawing', 'exportDrawing', 'pastePlain'] },
  ]
  const insert = insertGroups.flatMap(group => group.ids)
  const moreGroups: { label: string, ids: Command[] }[] = [
    { label: 'Tools', ids: ['hand', 'finger', 'lockTool', 'styleNext', 'lasso'] },
    { label: 'History', ids: ['undo', 'redo', 'clearDrawing'] },
    { label: 'Navigate', ids: ['search', 'objects', 'minimap', ...zoomCommands] },
    { label: 'View', ids: ['grid', 'snap', 'preferences', 'viewMode', 'zen', 'shortcuts', 'palette'] },
  ]
  const more = moreGroups.flatMap(group => group.ids)
  const hiddenInsert = compact && ['text', 'note', 'arrow', 'line', 'connection'].includes(tool)
  const hiddenMore = compact && ['hand', 'lasso'].includes(tool)
  const InsertIcon = hiddenInsert ? commands[tool].icon : Plus
  const MoreIcon = hiddenMore ? commands[tool].icon : Ellipsis
  return <nav className="canvas-dock" data-position={position} data-compact={compact || undefined} aria-label={t("Canvas tools")}>
    <div className="canvas-dock-strip">
      <CommandButton id="select" controls={controls} />
      {!compact && <><CommandButton id="hand" controls={controls} /><div className="canvas-divider" aria-hidden="true" /></>}
      {family('draw')}
      {family('shapes')}
      {!compact && <>{family('connectors')}{family('text')}<div className="canvas-divider" aria-hidden="true" /></>}
      <CommandChooser label="Insert" ids={insert} groups={insertGroups} controls={controls} side={side} active={hiddenInsert} disabled={!insert.some(controls.enabled)}>
        <InsertIcon aria-hidden="true" />
      </CommandChooser>
      <CommandButton id="thread" controls={controls} />
      {compact && <CommandChooser label="More tools" ids={more} groups={moreGroups} controls={controls} side={side} active={hiddenMore}>
        <MoreIcon aria-hidden="true" />
      </CommandChooser>}
    </div>
  </nav>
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
