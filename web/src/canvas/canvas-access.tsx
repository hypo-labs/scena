import { Users } from 'lucide-react'
import { useRef, useState } from 'react'
import { ManageAccess } from '../access/manage-access'
import type { Session } from '../access/hosted-api'
import { ReviewButton } from '../ui/review-controls'
import { phoneReviewLayout } from '../review/review-app'
import { useMedia } from './canvas-dock'

export function CanvasAccess({ board, title, session, onSessionEnded, onAccessChanged }: {
  board: string, title: string, session: Session, onSessionEnded: () => void, onAccessChanged: () => void,
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const phone = useMedia(phoneReviewLayout)
  return <>
    <ReviewButton ref={button} aria-label="Manage access" title="Manage access" onClick={() => setOpen(true)}>
      <Users aria-hidden="true" size={18} strokeWidth={1.55} />
    </ReviewButton>
    {open && <ManageAccess resourcePath={'/boards/' + encodeURIComponent(board)} title={title}
      account={{ session, onSessionEnded }} phone={phone} onAccessChanged={onAccessChanged}
      onClose={() => { setOpen(false); requestAnimationFrame(() => button.current?.focus()) }} />}
  </>
}
