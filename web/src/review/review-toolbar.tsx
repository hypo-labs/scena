import { Menu } from '@base-ui/react/menu'
import { roleLabels } from '../access/hosted-api'
import type { Role } from '../access/hosted-api'
import type { HostedAccount } from '../access/hosted-app'
import type { ReactNode, RefObject } from 'react'
import type { PreviewBridge } from '../preview/use-preview-bridge'
import darkSymbol from '../assets/scena-symbol-dark.svg?no-inline'
import lightSymbol from '../assets/scena-symbol-light.svg?no-inline'
import { menuItem, MenuItem, MenuPopup } from '../ui/menu'
import { buttonClass, Button, Icon, IconButton } from '../ui/controls'
import { ThemeOptions, useReviewTheme } from '../ui/review-theme'
import { guest } from './guest-access'
import { hosted, localReview } from './use-review'
import type { Snapshot } from './use-review'

type ReviewToolbarProps = {
  bridge: Pick<PreviewBridge, 'mode' | 'modePending' | 'closed' | 'phase' | 'reload' | 'close'>
  phone: boolean
  expanded: boolean
  revision?: string
  inspectButton: RefObject<HTMLButtonElement | null>
  expandButton: RefObject<HTMLButtonElement | null>
  threadsButton: RefObject<HTMLButtonElement | null>
  shareButton: RefObject<HTMLButtonElement | null>
  optionsButton: RefObject<HTMLButtonElement | null>
  connections?: { online: boolean, open: boolean, button: RefObject<HTMLButtonElement | null>, onOpen: () => void }
  drawer: boolean
  composing: boolean
  openCount: number
  canWrite: boolean
  canSubmit: boolean
  canPick: boolean
  hasDraft: boolean
  account?: HostedAccount
  embedded?: { toolsId: string, inboxId: string, review: string, readonly: boolean }
  role?: Role
  canManageAccess: boolean
  onAccess: () => void
  onTour?: () => void
  transfer?: { readOnly: boolean, open: () => void }
  onExpand: () => void
  onThreads: () => void
  onIdentity: () => void
  onInspect: () => void
  hidden?: boolean
  mobileOptions?: ReactNode
  notifications?: ReactNode
  selectionAction?: ReactNode
  onText: () => void
  onResume: () => void
}

export function statusText(bridge: Pick<PreviewBridge, 'closed' | 'phase'>, connection: string,
                           sourceStatus: Snapshot['source_status'] | undefined) {
  if (connection) return connection
  if (sourceStatus === 'invalid') return 'Invalid source'
  if (sourceStatus === 'unavailable') return 'Source unavailable'
  if (bridge.closed) return 'Preview closed'
  switch (bridge.phase.state) {
    case 'loading': return 'Loading preview'
    case 'ready': return 'Ready'
    case 'timeout': return 'Preview did not respond'
    case 'blocked': return 'Blocked resource: ' + bridge.phase.resource
  }
}

export function ReviewToolbar({ bridge, phone, expanded, revision, inspectButton, expandButton, transfer,
                                threadsButton, optionsButton, shareButton, connections, drawer, composing, openCount, canWrite, canSubmit, canPick, hasDraft,
                                account, embedded, role, canManageAccess, onAccess,
                                onTour, onExpand, onThreads, onIdentity, onInspect, hidden, mobileOptions, notifications, selectionAction, onText, onResume }: ReviewToolbarProps) {
  const inspecting = bridge.mode !== 'browse'
  const { theme } = useReviewTheme()
  const labelClass = embedded ? 'review-embedded-label' : phone ? 'hidden' : ''
  const comment = embedded ? 'Select element' : 'Comment'
  const cta = !embedded && phone && !expanded
  const collapseLabel = expanded ? 'Collapse review controls' : 'Expand review controls'
  const connectionButton = connections && <IconButton ref={connections.button} icon="globe" label={'Connections ' + (connections.online ? 'On' : 'Off')}
      aria-haspopup="dialog" aria-expanded={connections.open} className="min-h-11 shrink-0 gap-1.5 px-2"
      onClick={connections.onOpen}>
      <span className={expanded && phone ? 'hidden' : undefined}>Connections</span>
      <span className={connections.online ? 'font-semibold text-ink' : 'text-muted'}>{connections.online ? 'On' : 'Off'}</span>
    </IconButton>
  const toggle =
    <Button data-tour="expand" ref={expandButton} aria-label={collapseLabel} data-tip={cta ? undefined : collapseLabel}
      onClick={onExpand} aria-expanded={expanded} aria-controls={embedded?.toolsId ?? 'review-toolbar-tools'}
      className={cta && (connections || selectionAction) ? 'inline-flex h-11 min-w-[121px] items-center justify-center gap-2 px-3 font-semibold' :
        cta ? 'inline-flex h-12 min-w-[121px] items-center justify-center gap-2 rounded-surface border border-solid border-border bg-panel px-3 font-semibold shadow-lift' :
        connections || expanded || selectionAction ?
        'review-toolbar-toggle inline-flex items-center justify-center px-0' + (connections ? ' min-h-11 min-w-11' : '') :
        'inline-flex h-11 w-12 items-end justify-center border-0 p-0 enabled:hover:bg-transparent enabled:active:bg-transparent focus-visible:outline-none ' +
        '[&>svg]:h-[18px] [&>svg]:w-[38px] [&>svg]:rounded-t-control [&>svg]:border [&>svg]:border-b-0 ' +
        '[&>svg]:border-solid [&>svg]:border-border [&>svg]:bg-panel [&>svg]:px-2.5 [&>svg]:text-muted ' +
        '[&>svg]:[stroke-width:1.9] hover:[&>svg]:bg-active hover:[&>svg]:text-ink ' +
        'focus-visible:[&>svg]:bg-active focus-visible:[&>svg]:text-ink focus-visible:[&>svg]:outline ' +
        'focus-visible:[&>svg]:outline-2 focus-visible:[&>svg]:outline-offset-1 ' +
        'focus-visible:[&>svg]:[outline-color:var(--margin-focus)] motion-safe:[&>svg]:transition-colors'}>
      {cta && <><img alt="" width={20} height={17} src={theme === 'dark' ? darkSymbol : lightSymbol} />Review</>}
      <Icon name={expanded ? 'down' : 'up'} />
    </Button>
  return <footer aria-label="Review controls" data-ui data-review-occluder data-reveal-boundary
    data-mobile-cta={cta || undefined}
    data-selection-placement={selectionAction ? 'dock' : undefined}
    className="review-toolbar pointer-events-auto flex shrink-0 items-center text-sm">
    {!expanded && connectionButton}
    {!embedded && !hidden && toggle}
    <div id={embedded?.toolsId ?? 'review-toolbar-tools'} className="review-toolbar-tools" inert={!expanded} aria-hidden={!expanded}>
      <div className="flex min-w-0 items-center gap-0.5 whitespace-nowrap [&>*]:max-w-none [&>*]:shrink-0">
        <IconButton data-tour="pick" ref={inspectButton} icon={embedded ? 'selectElement' : 'comment'} label={comment} tooltip={phone ? comment : undefined} aria-pressed={inspecting || composing}
          aria-busy={bridge.modePending} disabled={!canPick && !inspecting && !composing} className="min-[360px]:px-2" onClick={onInspect}>
          <span className={labelClass}>{comment}</span>
        </IconButton>
        {inspecting && <IconButton icon="text" label="Pick text" tooltip="Pick text"
          className="hidden touch:inline-flex" aria-busy={bridge.modePending}
          aria-pressed={bridge.mode === 'text'} onClick={onText} />}
        <IconButton data-tour="threads" ref={threadsButton} icon="threads" label={`Threads, ${openCount} open`} tooltip={phone ? 'Threads' : undefined}
          aria-controls={drawer ? embedded?.inboxId ?? 'inbox-drawer' : undefined} aria-expanded={drawer} onClick={onThreads}
          className="px-2 tabular-nums"><span className={labelClass}>Threads</span><span className={phone && !embedded ? 'hidden' : 'text-xs text-muted'}>{openCount}</span></IconButton>
        {canManageAccess && <IconButton ref={shareButton} icon="share" label="Share" aria-haspopup="dialog"
          tooltip="Share" onClick={onAccess} className="min-[650px]:px-2">
          <span className={embedded ? 'hidden min-[650px]:inline' : labelClass}>Share</span>
        </IconButton>}
        {hasDraft && <IconButton icon="text" label="Resume comment" tooltip="Resume comment" onClick={onResume} />}
        {!embedded && expanded && selectionAction}
        {expanded && connectionButton}
        {notifications}
        {!phone && <span aria-hidden="true" className="mx-0.5 h-[22px] w-px bg-border" />}
        <Menu.Root>
          <Menu.Trigger ref={optionsButton} className={buttonClass + ' mr-0.5 inline-flex items-center justify-center px-0'}
            aria-label="Preview options" data-tip={phone ? 'Preview options' : undefined}>
            <Icon name="more" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner data-ui side="top" align="end" sideOffset={6} className="z-20">
              <MenuPopup>
                {account ? <div className="access-menu-account">
                  <strong>{account.session.user.name || account.session.user.email}</strong>
                  {role && <span>{roleLabels[role]}</span>}
                </div> : !canWrite && <div className="px-2.5 py-1 text-xs text-muted">{canSubmit ? 'Form submission access' : 'Read-only access'}</div>}
                {hosted && !embedded && <Menu.LinkItem className={menuItem + ' no-underline text-ink'} href="/"><Icon name="gallery" />Home</Menu.LinkItem>}
                {mobileOptions}
                {transfer && <MenuItem onClick={transfer.open}>{transfer.readOnly ? 'Transfer status' : 'Transfer review'}</MenuItem>}
                <ThemeOptions />
                {onTour && <MenuItem onClick={onTour}>Replay review tour</MenuItem>}
                <Menu.Separator className="my-1 h-px bg-border" />
                {!account && !guest && (canWrite || localReview || hosted) && !embedded?.readonly && <MenuItem onClick={onIdentity}>Display name</MenuItem>}
                {hosted && <MenuItem onClick={() => {
                  location.href = (embedded ? '/api/reviews/' + encodeURIComponent(embedded.review) : '/api' + location.pathname) + '/export'
                }}>Download HTML</MenuItem>}
                <MenuItem onClick={bridge.reload}>
                  {bridge.closed ? 'Open preview' : 'Reload preview'}
                </MenuItem>
                {!bridge.closed && <MenuItem onClick={bridge.close}>
                  Close preview
                </MenuItem>}
                {revision && <div className="px-2.5 py-1 text-xs text-muted" title={revision}>
                  Revision <span aria-hidden="true">{revision.slice(0, 8)}</span><span className="sr-only">{revision}</span>
                </div>}
                {account && <Menu.Separator className="mx-1 border-0 border-t border-solid border-border" />}
                {account && <MenuItem onClick={account.onSignOut}>Sign out</MenuItem>}
              </MenuPopup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
    </div>
    {(embedded || !expanded) && selectionAction}
    {connections && <span role="status" className="sr-only">External connections {connections.online ? 'on' : 'off'}.</span>}
    {embedded && toggle}
  </footer>
}
