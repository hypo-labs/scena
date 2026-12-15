import { Users } from 'lucide-react'
import { useRef, useState } from 'react'
import { hostedWrite, roleLabels } from '../access/hosted-api'
import type { Role, Session } from '../access/hosted-api'
import { IconButton, ReviewButton } from '../ui/review-controls'

type Grant = { id: string, name: string, role: Role | null, manage_access: boolean }

export function CanvasAccess({ board, session }: { board: string, session: Session }) {
  const api = '/api/boards/' + encodeURIComponent(board) + '/access'
  const dialog = useRef<HTMLDialogElement>(null)
  const [grants, setGrants] = useState<Grant[]>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  async function roster(change?: { user_id: string, role: string | null }) {
    setPending(true)
    setError('')
    try {
      if (change) {
        const response = await hostedWrite(api, session, change)
        if (!response.ok) throw Error()
      }
      const response = await fetch(api, { signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw Error()
      setGrants((await response.json()).people)
    } catch {
      setError('Could not load or change access. Close this window and try again.')
    } finally { setPending(false) }
  }

  return <>
    <ReviewButton aria-label="Canvas access" title="Canvas access" disabled={pending} onClick={() => {
      setGrants(undefined)
      dialog.current?.showModal()
      void roster()
    }}><Users aria-hidden="true" size={18} strokeWidth={1.55} /></ReviewButton>
    <dialog ref={dialog} aria-labelledby="canvas-access-heading" className="access-panel"
      onKeyDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
      <header className="access-panel-head">
        <h2 className="inbox-heading" id="canvas-access-heading">Canvas access</h2>
        <IconButton icon="close" label="Close" onClick={() => dialog.current?.close()} />
      </header>
      <div className="access-panel-body pb-4">
        <p className="mt-1 mb-4 text-sm text-muted">Share each HTML artifact separately so collaborators can open its preview.</p>
        {grants?.map(person => <label key={person.id} className="flex flex-wrap items-center justify-between gap-3 text-sm border-0 border-t border-solid border-border py-3">
          <span className="[overflow-wrap:anywhere]">{person.name}</span>
          {person.manage_access ? <span>Manager</span> :
            <select className="review-field min-h-11 max-w-full rounded-control px-2 phone:text-base" disabled={pending} value={person.role ?? ''}
              onChange={event => void roster({ user_id: person.id, role: event.target.value || null })}>
              <option value="">No access</option>
              {Object.entries(roleLabels).map(([role, label]) => <option key={role} value={label}>{label}</option>)}
            </select>}
        </label>)}
        {pending && <p className="text-sm text-muted" role="status">Working…</p>}
        {error && <p className="text-sm text-[var(--margin-rust)]" role="alert">{error}</p>}
      </div>
    </dialog>
  </>
}
