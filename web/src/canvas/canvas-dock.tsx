import { Check, ChevronDown, Ellipsis, PanelBottom, PanelLeft, PanelRight, Plus, Search } from 'lucide-react'
import { Popover } from '@base-ui/react/popover'
import { useLayoutEffect, useRef, useState } from 'react'
import { buttonClass } from '../ui/review-controls'
import { commandIds, commands, families, shortcutLabel, viewCommands, zoomCommands } from './tools'
import type { Command, CommandControls, Tool, ToolFamily } from './tools'

type Position = 'bottom' | 'left' | 'right'
const preference = 'scena.canvas.dock'
const tablet = '(any-pointer: coarse) and (min-width: 600px) and (min-height: 480px)'

export function useDockPosition() {
  const [position, setPosition] = useState<Position>(() => {
    try {
      const saved = localStorage.getItem(preference)
      if (saved === 'left' || saved === 'right') return saved
    } catch { /* Storage can be disabled. */ }
    return 'bottom'
  })
  const [wide, setWide] = useState(() => matchMedia(tablet).matches)
  useLayoutEffect(() => {
    const query = matchMedia(tablet)
    const update = () => setWide(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  const Icon = position === 'bottom' ? PanelBottom : position === 'left' ? PanelLeft : PanelRight
  return {
    position: wide ? position : 'bottom' as const,
    control: wide && <label className="canvas-dock-position" title="Toolbar position">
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
  const { label: name, icon: Icon } = commands[id]
  const shortcut = shortcutLabel(id)
  return <button type="button" className={buttonClass} aria-label={name} title={name + (shortcut ? ' (' + shortcut + ')' : '')}
    disabled={!controls.enabled(id)} aria-pressed={controls.pressed(id)} onClick={event => controls.run(id, event.currentTarget)}>
    <Icon aria-hidden="true" />{label && <span>{name}</span>}
  </button>
}

export function CommandList({ ids, controls, choose }: {
  ids: readonly Command[], controls: CommandControls, choose: (id: Command, opener: HTMLElement) => void
}) {
  return <div className="canvas-command-list" onKeyDown={event => {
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
    {ids.map(id => {
      const { label, icon: Icon } = commands[id]
      const checked = controls.pressed(id)
      return <button key={id} type="button" className="canvas-command-row review-button" aria-label={label} disabled={!controls.enabled(id)}
        aria-pressed={checked} onClick={event => choose(id, event.currentTarget)}>
        <Icon aria-hidden="true" /><span>{label}</span>
        {shortcutLabel(id) && <kbd>{shortcutLabel(id)}</kbd>}
        {checked && <Check aria-hidden="true" />}
      </button>
    })}
  </div>
}

export function CommandChooser({ label, ids, controls, side = 'top', children, grid = false, disabled, active }: {
  label: string, ids: readonly Command[], controls: CommandControls, side?: 'top' | 'left' | 'right',
  children: React.ReactNode, grid?: boolean, disabled?: boolean, active?: boolean,
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger ref={trigger} className={buttonClass + ' canvas-chooser-trigger'} aria-label={label} title={label}
      disabled={disabled} data-active={active || undefined}>{children}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side={side} sideOffset={10} className="canvas-command-positioner">
        <Popover.Popup className={'canvas-command-popup' + (grid ? ' canvas-tool-grid' : '')} aria-label={label}>
          <h2>{label}</h2>
          <CommandList ids={ids} controls={controls} choose={id => {
            setOpen(false)
            controls.run(id, trigger.current ?? undefined)
          }} />
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
}

export function CanvasDock({ tool, controls, position, remembered }: {
  tool: Tool, controls: CommandControls, position: Position, remembered: Record<ToolFamily, Tool>,
}) {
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

  const insert: Command[] = ['artifact', 'image', 'embed', 'library', 'mermaid', 'chart', 'importDrawing', 'exportDrawing', 'generateDiagram', 'wireframeToCode', ...(compact ? ['text', 'note', 'arrow', 'line', 'connection'] as const : [])]
  const more: Command[] = ['hand', 'finger', 'lockTool', ...viewCommands, ...zoomCommands]
  return <nav className="canvas-dock" data-position={position} data-compact={compact || undefined} aria-label="Canvas tools">
    <div className="canvas-dock-strip">
      <CommandButton id="select" controls={controls} />
      {!compact && <><CommandButton id="hand" controls={controls} /><div className="canvas-divider" aria-hidden="true" /></>}
      {family('draw')}
      {family('shapes')}
      {!compact && <>{family('connectors')}{family('text')}<div className="canvas-divider" aria-hidden="true" /></>}
      <CommandChooser label="Insert" ids={insert} controls={controls} side={side} disabled={!insert.some(controls.enabled)}>
        <Plus aria-hidden="true" />
      </CommandChooser>
      <CommandButton id="thread" controls={controls} />
      {compact && <CommandChooser label="More tools" ids={more} controls={controls} side={side}>
        <Ellipsis aria-hidden="true" />
      </CommandChooser>}
    </div>
  </nav>
}

export function CommandPalette({ controls, close, opener, help }: {
  controls: CommandControls, close: () => void, opener?: HTMLElement, help?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const matches = commandIds.filter(id => id !== 'palette' && (help ? !!shortcutLabel(id) : controls.enabled(id)) &&
    (commands[id].label + ' ' + (shortcutLabel(id) ?? '')).toLowerCase().includes(query.toLowerCase()))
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
  return <dialog ref={dialog} className="canvas-command-palette canvas-command-popup" aria-label={help ? 'Keyboard shortcuts' : 'Command palette'}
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
      <input autoFocus type="search" aria-label="Search commands" placeholder="Search commands…" value={query}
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
    {matches.length ? <CommandList ids={matches} controls={controls} choose={choose} /> : <p>No matching commands</p>}
  </dialog>
}
