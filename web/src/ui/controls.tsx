import { Button as BaseButton } from '@base-ui/react/button'
import {
  type LucideIcon, Bot, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Crosshair, Ellipsis, FileText, Globe, LayoutGrid,
  Maximize, MessageSquarePlus, MessagesSquare, Minimize, Moon, MousePointerSquareDashed, Quote, Search, Send, Share2, Sun, Trash2, Type, Undo2, X,
} from 'lucide-react'
import type { ComponentProps, KeyboardEventHandler, Ref } from 'react'

// Use the class directly on native elements and Base UI triggers with their own interaction model.
export const buttonClass = 'review-button max-w-full touch-manipulation [overflow-wrap:anywhere]'

const variants = {
  ghost: '',
  danger: 'review-button-danger',
  primary: 'review-button-primary',
  surface: 'review-button-surface',
}

const icons = {
  agent: Bot,
  send: Send,
  share: Share2,
  gallery: LayoutGrid,
  globe: Globe,
  sun: Sun,
  moon: Moon,
  file: FileText,
  quote: Quote,
  search: Search,
  comment: MessageSquarePlus,
  threads: MessagesSquare,
  up: ChevronUp,
  down: ChevronDown,
  maximize: Maximize,
  minimize: Minimize,
  left: ChevronLeft,
  right: ChevronRight,
  close: X,
  check: Check,
  reopen: Undo2,
  more: Ellipsis,
  locate: Crosshair,
  selectElement: MousePointerSquareDashed,
  text: Type,
  trash: Trash2,
}

type IconName = keyof typeof icons | LucideIcon

export function Icon({ name, className = '' }: { name: IconName, className?: string }) {
  const Glyph = typeof name === 'string' ? icons[name] : name
  return <Glyph aria-hidden="true" size={16} strokeWidth={1.7}
    className={'pointer-events-none shrink-0 size-(--control-icon) ' + className} />
}

type ButtonProps = Omit<BaseButton.Props, 'className'> & {
  ref?: Ref<HTMLButtonElement>
  variant?: keyof typeof variants
  size?: 'compact' | 'form'
  className?: string
}

export function Button({ variant = 'ghost', size = 'compact', className, ...props }: ButtonProps) {
  const classes = [buttonClass, variants[variant], size === 'form' && 'review-button-form', className]
  return <BaseButton {...props} className={classes.filter(Boolean).join(' ')} />
}

export function IconButton({ icon, label, tooltip, className = '', children, ...props }:
  Omit<ButtonProps, 'aria-label'> & { icon: IconName, label: string, tooltip?: string }) {
  return <Button {...props} aria-label={label} data-tip={tooltip}
    className={'inline-flex items-center justify-center gap-1 px-0 ' + className}>
    <Icon name={icon} />{children}
  </Button>
}

const fieldBase = 'review-field block w-full min-w-0 rounded-control text-sm font-normal phone:text-base touch:text-base'

const fieldClass = fieldBase + ' min-h-11 px-2.5'

export function TextField({ className = '', ...props }: ComponentProps<'input'>) {
  return <input {...props} className={fieldClass + ' ' + className} />
}

export function Select({ className = '', ...props }: ComponentProps<'select'>) {
  return <span className="relative block min-w-0">
    <select className={fieldBase + ' min-h-11 appearance-none truncate ps-2.5 pe-9 enabled:cursor-pointer ' + className} {...props} />
    <span className="pointer-events-none absolute flex end-2.5 top-1/2 -translate-y-1/2 text-muted"><Icon name="down" /></span>
  </span>
}

export function PanelSearch({ label, placeholder = label + '…', value, onChange, onKeyDown, autoFocus, ref, className = '', form = false }: {
  ref?: Ref<HTMLInputElement>
  label: string, value: string, onChange: (value: string) => void, autoFocus?: boolean
  placeholder?: string, className?: string, form?: boolean, onKeyDown?: KeyboardEventHandler<HTMLInputElement>
}) {
  return <label className={'relative block min-w-0 ' + (form ? '' : 'mb-1.5 ') + className}>
    <span className="pointer-events-none absolute flex top-1/2 start-2.5 -translate-y-1/2 text-muted"><Icon name="search" /></span>
    <input ref={ref} type="search" aria-label={label} autoFocus={autoFocus}
      className={fieldBase + ' py-1 ps-9 pe-2.5 ' + (form ? 'min-h-11' : 'min-h-9 touch:min-h-11')}
      placeholder={placeholder} autoComplete="off" value={value} onKeyDown={onKeyDown} onChange={event => onChange(event.target.value)} />
  </label>
}

export function PanelFilters<Value extends string>({ label, options, current, onChange, className = '' }: {
  label: string, options: ReadonlyArray<{ value: Value, label: string, count: number }>,
  current: Value, onChange: (value: Value) => void, className?: string,
}) {
  return <div role="group" aria-label={label}
    className={'flex items-center gap-3 border-0 border-b border-solid border-border ' + className}>
    {options.map(option => <Button key={option.value} className="inbox-filter px-1"
      aria-pressed={current === option.value} onClick={() => onChange(option.value)}>
      {option.label} <span className="ml-1 text-xs tabular-nums text-muted">{option.count}</span>
    </Button>)}
  </div>
}
