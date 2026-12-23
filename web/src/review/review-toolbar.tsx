import { Menu } from '@base-ui/react/menu'
import { roleLabels } from '../access/hosted-api'
import type { Role } from '../access/hosted-api'
import type { HostedAccount } from '../access/hosted-app'
import type { ReactNode, RefObject } from 'react'
import type { PreviewBridge } from '../preview/use-preview-bridge'
import { menuItem, menuPopup } from '../ui/menu'
import { buttonClass, Icon, IconButton } from '../ui/review-controls'
import { ThemeOptions } from '../ui/review-theme'
import { guest } from './guest-access'
import { hosted, localReview } from './use-review'
import type { NotificationPreferences, Snapshot } from './use-review'

type ReviewToolbarProps = {
  bridge: Pick<PreviewBridge, 'mode' | 'modePending' | 'closed' | 'phase' | 'reload' | 'close'>
  phone: boolean
  expanded: boolean
  revision?: string
  inspectButton: RefObject<HTMLButtonElement | null>
  expandButton: RefObject<HTMLButtonElement | null>
  threadsButton: RefObject<HTMLButtonElement | null>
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
  notifications?: { preferences: NotificationPreferences, pending: boolean, onChange: (preferences: NotificationPreferences) => void }
  canManageAccess: boolean
  onAccess: () => void
  onExpand: () => void
  onThreads: () => void
  onIdentity: () => void
  onInspect: () => void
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

export function ReviewToolbar({ bridge, phone, expanded, revision, inspectButton, expandButton,
                                threadsButton, optionsButton, connections, drawer, composing, openCount, canWrite, canSubmit, canPick, hasDraft,
                                account, embedded, role, notifications, canManageAccess, onAccess,
                                onExpand, onThreads, onIdentity, onInspect, selectionAction, onText, onResume }: ReviewToolbarProps) {
  const inspecting = bridge.mode !== 'browse'
  const labelClass = embedded ? 'review-embedded-label' : connections ? 'hidden min-[650px]:inline' : selectionAction ? 'hidden min-[550px]:inline' :
    hosted ? 'hidden min-[450px]:inline' : 'hidden min-[360px]:inline'
  const collapseLabel = expanded ? 'Collapse review controls' : 'Expand review controls'
  return <footer aria-label="Review controls" data-ui data-review-occluder data-reveal-boundary
    data-selection-placement={selectionAction ? 'dock' : undefined}
    className="review-toolbar pointer-events-auto flex shrink-0 items-center text-[.875rem]">
    <div id={embedded?.toolsId ?? 'review-toolbar-tools'} className="review-toolbar-tools" inert={!expanded} aria-hidden={!expanded}>
      <div className="flex min-w-0 items-center gap-0.5 whitespace-nowrap [&>*]:max-w-none [&>*]:shrink-0">
        {hosted && !embedded && <a href="/" aria-label="All artifacts" data-tip="All artifacts"
          className={buttonClass + ' inline-flex items-center justify-center px-0 hover:bg-active'}>
          <Icon name="gallery" />
        </a>}
        <IconButton ref={inspectButton} icon="locate" label="Pick element" tooltip={phone ? 'Pick element' : undefined} aria-pressed={inspecting || composing}
          aria-busy={bridge.modePending} disabled={!canPick && !inspecting && !composing} className="min-[360px]:px-2" onClick={onInspect}>
          <span className={labelClass}>Pick element</span>
        </IconButton>
        {inspecting && <IconButton icon="text" label="Pick text" tooltip="Pick text"
          className="hidden touch:inline-flex" aria-busy={bridge.modePending}
          aria-pressed={bridge.mode === 'text'} onClick={onText} />}
        <IconButton ref={threadsButton} icon="threads" label={`Threads, ${openCount} open`} tooltip={phone ? 'Threads' : undefined}
          aria-controls={drawer ? embedded?.inboxId ?? 'inbox-drawer' : undefined} aria-expanded={drawer} onClick={onThreads}
          className="px-2 tabular-nums"><span className={labelClass}>Threads</span><span className="text-xs text-muted">{openCount}</span></IconButton>
        {hasDraft && <IconButton icon="text" label="Resume comment" tooltip="Resume comment" onClick={onResume} />}
        {!phone && <span aria-hidden="true" className="mx-0.5 h-[22px] w-px bg-border" />}
        <Menu.Root>
          <Menu.Trigger ref={optionsButton} className={buttonClass + ' mr-0.5 inline-flex items-center justify-center px-0'}
            aria-label="Preview options" data-tip={phone ? 'Preview options' : undefined}>
            <Icon name="more" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner data-ui side="top" align="end" sideOffset={6} className="z-20">
              <Menu.Popup className={menuPopup}>
                {account ? <div className="access-menu-account">
                  <strong>{account.session.user.name || account.session.user.email}</strong>
                  {role && <span>{roleLabels[role]}</span>}
                </div> : !canWrite && <div className="px-2.5 py-1 text-xs text-muted">{canSubmit ? 'Form submission access' : 'Read-only access'}</div>}
                {canManageAccess && <Menu.Item className={menuItem} onClick={onAccess}>Manage access</Menu.Item>}
                <ThemeOptions />
                {notifications && <>
                  <Menu.Separator className="my-1 h-px bg-border" />
                  <Menu.CheckboxItem className={menuItem + ' gap-2'} checked={notifications.preferences.desktop_alerts}
                    disabled={notifications.pending} closeOnClick
                    onCheckedChange={desktop_alerts => notifications.onChange({ ...notifications.preferences, desktop_alerts })}>
                    Desktop alerts<Menu.CheckboxItemIndicator className="ml-auto"><Icon name="check" /></Menu.CheckboxItemIndicator>
                  </Menu.CheckboxItem>
                  <Menu.CheckboxItem className={menuItem + ' gap-2'} checked={notifications.preferences.agent_replies}
                    disabled={notifications.pending || !notifications.preferences.desktop_alerts} closeOnClick
                    onCheckedChange={agent_replies => notifications.onChange({ ...notifications.preferences, agent_replies })}>
                    Agent replies<Menu.CheckboxItemIndicator className="ml-auto"><Icon name="check" /></Menu.CheckboxItemIndicator>
                  </Menu.CheckboxItem>
                </>}
                <Menu.Separator className="my-1 h-px bg-border" />
                {!account && !guest && (canWrite || localReview || hosted) && !embedded?.readonly && <Menu.Item className={menuItem} onClick={onIdentity}>Display name</Menu.Item>}
                {hosted && <Menu.Item className={menuItem} onClick={() => {
                  location.href = (embedded ? '/api/reviews/' + encodeURIComponent(embedded.review) : '/api' + location.pathname) + '/export'
                }}>Download HTML</Menu.Item>}
                <Menu.Item className={menuItem} onClick={bridge.reload}>
                  {bridge.closed ? 'Open preview' : 'Reload preview'}
                </Menu.Item>
                {!bridge.closed && <Menu.Item className={menuItem} onClick={bridge.close}>
                  Close preview
                </Menu.Item>}
                {revision && <div className="px-2.5 py-1 text-xs text-muted" title={revision}>
                  Revision <span aria-hidden="true">{revision.slice(0, 8)}</span><span className="sr-only">{revision}</span>
                </div>}
                {account && <Menu.Separator className="mx-1 border-0 border-t border-solid border-border" />}
                {account && <Menu.Item className={menuItem} onClick={account.onSignOut}>Sign out</Menu.Item>}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
    </div>
    {selectionAction}
    {connections && <IconButton ref={connections.button} icon="globe" label={'Connections ' + (connections.online ? 'On' : 'Off')}
      aria-haspopup="dialog" aria-expanded={connections.open} className="min-h-11 shrink-0 gap-1.5 px-2"
      onClick={connections.onOpen}>
      <span className={expanded ? 'hidden min-[650px]:inline' : undefined}>Connections</span>
      <span className={connections.online ? 'font-semibold text-ink' : 'text-muted'}>{connections.online ? 'On' : 'Off'}</span>
    </IconButton>}
    {connections && <span role="status" className="sr-only">External connections {connections.online ? 'on' : 'off'}.</span>}
    <IconButton ref={expandButton} icon={expanded ? 'down' : 'up'} label={collapseLabel} tooltip={collapseLabel}
      onClick={onExpand} aria-expanded={expanded} aria-controls={embedded?.toolsId ?? 'review-toolbar-tools'} className={connections ? 'review-toolbar-toggle min-h-11 min-w-11' : expanded || selectionAction ? 'review-toolbar-toggle' :
        'h-11 w-12 items-end border-0 p-0 enabled:hover:bg-transparent enabled:active:bg-transparent focus-visible:outline-none ' +
        '[&>svg]:h-[18px] [&>svg]:w-[38px] [&>svg]:rounded-t-control [&>svg]:border [&>svg]:border-b-0 ' +
        '[&>svg]:border-solid [&>svg]:border-border [&>svg]:bg-panel [&>svg]:px-2.5 [&>svg]:text-muted ' +
        '[&>svg]:[stroke-width:1.9] hover:[&>svg]:bg-active hover:[&>svg]:text-ink ' +
        'focus-visible:[&>svg]:bg-active focus-visible:[&>svg]:text-ink focus-visible:[&>svg]:outline ' +
        'focus-visible:[&>svg]:outline-2 focus-visible:[&>svg]:outline-offset-1 ' +
        'focus-visible:[&>svg]:[outline-color:var(--margin-focus)] motion-safe:[&>svg]:transition-colors'} />
  </footer>
}
