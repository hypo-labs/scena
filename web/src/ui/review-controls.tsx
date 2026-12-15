import { Button } from '@base-ui/react/button'
import {
  Bot, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Crosshair, Ellipsis, FileText, LayoutGrid,
  MapPinOff, Maximize, MessageSquarePlus, MessagesSquare, Minimize, Moon, Quote, Search, Sun, Type, Undo2, X,
} from 'lucide-react'
import type { Ref } from 'react'

export const buttonClass = 'review-button min-h-11 min-w-11 max-w-full touch-manipulation ' +
  'rounded-control px-2 py-1 [overflow-wrap:anywhere]'

const icons = {
  agent: Bot,
  gallery: LayoutGrid,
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
  locationUnconfirmed: MapPinOff,
  text: Type,
}

type IconName = keyof typeof icons

export function Icon({ name }: { name: IconName }) {
  const Glyph = icons[name]
  return <Glyph aria-hidden="true" size={18} strokeWidth={1.55}
    className="pointer-events-none shrink-0" />
}

type ReviewButtonProps = Omit<Button.Props, 'className'> & {
  ref?: Ref<HTMLButtonElement>
  primary?: boolean
  className?: string
}

export function ReviewButton({ primary, className = '', ...props }: ReviewButtonProps) {
  return <Button className={buttonClass + (primary ? ' review-button-primary font-[650]' : '') + ' ' + className}
    {...props} />
}

export function IconButton({ icon, label, tooltip, className = '', children, ...props }:
  ReviewButtonProps & { icon: IconName, label: string, tooltip?: string }) {
  return <ReviewButton aria-label={label} data-tip={tooltip} className={
    'inline-flex items-center justify-center gap-1 px-0 ' + className
  } {...props}>
    <Icon name={icon} />{children}
  </ReviewButton>
}

export function PanelSearch({ label, value, onChange, autoFocus }: {
  label: string, value: string, onChange: (value: string) => void, autoFocus?: boolean
}) {
  return <label className="relative mb-1.5 block">
    <span className="sr-only">{label}</span>
    <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted"><Icon name="search" /></span>
    <input type="search" autoFocus={autoFocus} className="review-field min-h-11 w-full rounded-control py-1 pr-2 pl-9 text-sm phone:text-base touch:text-base"
      placeholder={label + '…'} autoComplete="off" value={value} onChange={event => onChange(event.target.value)} />
  </label>
}

export function UnconfirmedLocation() {
  return <span role="img" aria-label="Location unconfirmed" title="Location unconfirmed"
    className="inline-flex shrink-0 items-center px-1 text-muted">
    <Icon name="locationUnconfirmed" />
  </span>
}

export function PanelFilters<Value extends string>({ label, options, current, onChange, className = '' }: {
  label: string, options: ReadonlyArray<{ value: Value, label: string, count: number }>,
  current: Value, onChange: (value: Value) => void, className?: string,
}) {
  return <div role="group" aria-label={label}
    className={'flex items-center gap-3 border-0 border-b border-solid border-border ' + className}>
    {options.map(option => <ReviewButton key={option.value} className="inbox-filter rounded-b-none px-1"
      aria-pressed={current === option.value} onClick={() => onChange(option.value)}>
      {option.label} <span className="ml-1 text-xs tabular-nums text-muted">{option.count}</span>
    </ReviewButton>)}
  </div>
}
