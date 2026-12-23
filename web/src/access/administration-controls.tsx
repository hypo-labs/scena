import { Dialog } from '@base-ui/react/dialog'
import { ArrowLeft, ChevronRight, CircleAlert, Info, X, type LucideIcon } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { ReviewButton } from '../ui/review-controls'

export type Change =
  | { path: '/policy' | '/default-organization' | '/organizations' | `/organizations/${string}` | `/people/${string}` | `/invitations/${string}`, payload?: object, message: string, self?: boolean }
  | { path: '/invitations', payload: { email: string, provider: string, organization_id: string | null } }

export type Controls = { busy: boolean, error: string, close: () => void, save: (change: Change) => void }

export function plural(count: number, unit: string) {
  return count + ' ' + unit + (count === 1 ? '' : 's')
}

export function validDomain(domain: string) {
  return domain.length <= 253 && domain.includes('.') &&
    domain.split('.').every(part => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
}

export function Note({ warning, children }: { warning?: boolean, children: ReactNode }) {
  const Icon = warning ? CircleAlert : Info
  return <div className="admin-note" role={warning ? 'alert' : undefined}>
    <Icon size={18} aria-hidden /><span>{children}</span>
  </div>
}

export function Pair({ label, children }: { label: string, children: ReactNode }) {
  return <div className="admin-pair"><span>{label}</span><span>{children}</span></div>
}

export function Drawer({ busy, protectLink, close, fallback, children }: {
  busy: boolean, protectLink: boolean, close: () => void, fallback: RefObject<HTMLElement | null>, children: ReactNode,
}) {
  const trigger = useRef(document.activeElement)
  return <Dialog.Root open onOpenChange={open => { if (!open) close() }} disablePointerDismissal={busy || protectLink}>
    <Dialog.Portal>
      <Dialog.Backdrop className="identity-backdrop fixed inset-0 z-40" />
      <Dialog.Viewport className="admin-viewport fixed inset-0 z-40 flex">
        <Dialog.Popup className="admin-drawer" initialFocus={false} finalFocus={() => {
          const target = trigger.current
          return target instanceof HTMLButtonElement && target.isConnected && !target.disabled ? target : fallback.current
        }}>
          {children}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}

export function DrawerTitle({ back, busy, icon, children }: {
  back?: () => void, busy?: boolean, icon?: ReactNode, children: ReactNode,
}) {
  const title = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    const popup = title.current?.closest('[role="dialog"]')
    popup?.scrollTo(0, 0)
    const email = popup?.querySelector<HTMLInputElement>('input[type=email]')
    const target = email ?? title.current
    target?.focus({ preventScroll: true })
  }, [])
  return <>
    <div className="admin-drawer-bar">
      {back && <ReviewButton disabled={busy} onClick={back}><ArrowLeft size={18} aria-hidden /> Back</ReviewButton>}
      <Dialog.Close disabled={busy} render={<ReviewButton aria-label="Close" />}><X size={22} aria-hidden /></Dialog.Close>
    </div>
    {icon}
    <Dialog.Title className="review-heading" tabIndex={-1} ref={title}>{children}</Dialog.Title>
  </>
}

export function ActionRow({ icon: Icon, title, detail, onClick, critical }: {
  icon: LucideIcon, title: string, detail: string, onClick: () => void, critical?: boolean,
}) {
  return <ReviewButton className="admin-action" data-critical={critical} onClick={onClick}>
    <Icon size={21} aria-hidden /><span>{title}<small>{detail}</small></span><ChevronRight size={17} aria-hidden />
  </ReviewButton>
}

export function Actions({ label, critical, cancel, confirm, busy, disabled, error }: {
  label: string, critical?: boolean, cancel: () => void, confirm?: () => void, busy?: boolean, disabled?: boolean, error?: string,
}) {
  return <div className="admin-actions">
    {error && <Note warning>{error}</Note>}
    <ReviewButton primary disabled={busy || disabled} data-critical={critical} type={confirm ? 'button' : 'submit'}
      onClick={confirm}>{label}</ReviewButton>
    <ReviewButton disabled={busy} type="button" onClick={cancel}>Cancel</ReviewButton>
  </div>
}
