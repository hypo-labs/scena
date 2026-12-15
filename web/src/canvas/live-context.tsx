import { shareHeaders } from './share'
import { Camera, ImagePlus, Users } from 'lucide-react'
import { useRef, useState } from 'react'
import { hostedWrite, roleLabels } from '../access/hosted-api'
import type { Role, Session } from '../access/hosted-api'
import { IconButton, ReviewButton } from '../ui/review-controls'

type Grant = { id: string, name: string, role: Role | null, manage_access: boolean }
type Props = {
  board: string, contextKey: string, selection: string[], session?: Session, manageAccess: boolean, canEdit: boolean
}

// Region Capture binds the chosen track to our own document. Never fall back
// to sending the desktop, a different tab, or the untrimmed video stream.
async function captureView(): Promise<ImageBitmap> {
  const surface = document.querySelector('[data-board-surface]')
  const target = (window as Window & { CropTarget?: { fromElement(element: Element): Promise<unknown> } }).CropTarget
  if (!surface || !target || !navigator.mediaDevices?.getDisplayMedia) {
    throw Error('Choose a PNG screenshot instead. This browser cannot capture the canvas.')
  }
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'browser' }, audio: false, preferCurrentTab: true,
  } as DisplayMediaStreamOptions)
  const video = document.createElement('video')
  try {
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { cropTo(target: unknown): Promise<void> }
    if (track.getSettings().displaySurface !== 'browser' || !track.cropTo) throw Error('Choose this browser tab.')
    await track.cropTo(await target.fromElement(surface))
    video.muted = true
    video.srcObject = stream
    await video.play()
    return await createImageBitmap(video)
  } finally {
    stream.getTracks().forEach(track => track.stop())
    video.srcObject = null
  }
}

export function LiveContext({ board, contextKey, selection, session, manageAccess, canEdit }: Props) {
  const api = '/api/boards/' + encodeURIComponent(board)
  const dialog = useRef<HTMLDialogElement>(null)
  const captured = useRef('')
  const upload = useRef<HTMLInputElement>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const [object, setObject] = useState('')
  const [grants, setGrants] = useState<Grant[]>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [png, setPng] = useState<Blob>()

  async function roster(change?: { user_id: string, role: string | null }) {
    if (!session) return
    setPending(true)
    setError('')
    try {
      if (change) {
        const response = await hostedWrite(api + '/access', session, change)
        if (!response.ok) throw Error()
      }
      const response = await fetch(api + '/access', {signal: AbortSignal.timeout(5000)})
      if (!response.ok) throw Error()
      setGrants((await response.json()).people)
    } catch {
      setError('Could not load or change access. Close this window and try again.')
    } finally { setPending(false) }
  }

  async function choose(file?: File) {
    setError('')
    setPending(true)
    captured.current = contextKey
    setPng(undefined)
    try {
      if (file && (file.type !== 'image/png' || file.size > 16 * 1024 * 1024)) throw Error()
      // Remove the modal from the compositor while the user chooses the tab.
      if (!file) dialog.current!.close()
      const bitmap = await (file ? createImageBitmap(file) : captureView())
      const canvas = preview.current!
      const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.round(bitmap.width * scale)
      canvas.height = Math.round(bitmap.height * scale)
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (!blob || blob.size > 4 * 1024 * 1024) throw Error()
      setPng(blob)
    } catch {
      setError('Could not capture this tab. Choose a smaller PNG screenshot instead.')
    } finally {
      setPending(false)
      if (dialog.current && !dialog.current.open) dialog.current.showModal()
    }
  }

  async function share() {
    if (!png) return
    setPending(true)
    try {
      const response = await fetch(api + '/context/' + encodeURIComponent(object), {
        method: 'POST', headers: { ...shareHeaders(), 'Content-Type': 'image/png', 'X-Scena-Context': captured.current, ...(session && { 'X-Scena-CSRF': session.csrf_token }) },
        signal: AbortSignal.timeout(15000), body: png,
      })
      if (response.status === 409) {
        setPng(undefined)
        setError('The canvas changed. Capture a new screenshot to share the current view.')
        return
      }
      if (!response.ok) throw Error()
      dialog.current?.close()
      setPng(undefined)
    } catch {
      setError('Could not save this screenshot. Check that the object still exists and try again.')
    } finally { setPending(false) }
  }

  function show(id: string) {
    setObject(id)
    setGrants(undefined)
    setError('')
    setPng(undefined)
    dialog.current?.showModal()
    if (!id) void roster()
  }

  return <>
    {canEdit && selection.length === 1 && <ReviewButton aria-label="Attach screenshot" title="Attach screenshot"
      disabled={pending} onClick={() => show(selection[0]!)}><Camera aria-hidden="true" size={18} strokeWidth={1.55} /></ReviewButton>}
    {manageAccess && session && <ReviewButton aria-label="Canvas access" title="Canvas access"
      disabled={pending} onClick={() => show('')}><Users aria-hidden="true" size={18} strokeWidth={1.55} /></ReviewButton>}
    <dialog ref={dialog} aria-labelledby="context-heading" className="access-panel"
      onKeyDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
      <header className="access-panel-head">
        <h2 className="inbox-heading" id="context-heading">{object ? 'Attach screenshot' : 'Canvas access'}</h2>
        <IconButton icon="close" label="Close" onClick={() => dialog.current?.close()} />
      </header>
      <div className="access-panel-body pb-4">
        {object ? <>
          <p className="mt-1 mb-4 text-sm text-muted">Anyone with access to this canvas and object can read the image. Attaching replaces its previous screenshot.</p>
          <div className="grid gap-3">
            <ReviewButton className="review-button-surface inline-flex items-center justify-center gap-2 text-sm" disabled={pending} onClick={() => void choose()}>
              <Camera aria-hidden="true" size={18} strokeWidth={1.55} />Capture this tab</ReviewButton>
            <input type="file" accept="image/png" hidden ref={upload} aria-label="Choose a PNG" disabled={pending} onChange={event => {
              const file = event.target.files?.[0]
              if (file) void choose(file)
              event.target.value = ''
            }} />
            <ReviewButton className="inline-flex w-full items-center justify-center gap-2 border border-dashed border-border bg-field py-5 text-sm" disabled={pending}
              onClick={() => upload.current?.click()} onDragOver={event => event.preventDefault()}
              onDrop={event => {
                event.preventDefault()
                const file = event.dataTransfer.files[0]
                if (file && !pending) void choose(file)
              }}><ImagePlus aria-hidden="true" size={18} strokeWidth={1.55} />Drop a PNG or choose a file</ReviewButton>
          </div>
          <canvas ref={preview} aria-label="Screenshot preview" hidden={!png} className="mx-auto mt-3 max-h-[40dvh] max-w-full rounded-control border border-solid border-border object-contain" />
          <ReviewButton primary className="mt-4 block ms-auto px-3 text-sm phone:w-full" disabled={!png || pending} onClick={() => void share()}>Attach to selection</ReviewButton>
        </> : <>
          <p className="mt-1 mb-4 text-sm text-muted">Share each HTML artifact separately so collaborators can open its preview.</p>
          {grants?.map(person => <label key={person.id} className="flex flex-wrap items-center justify-between gap-3 text-sm border-0 border-t border-solid border-border py-3">
            <span className="[overflow-wrap:anywhere]">{person.name}</span>
            {person.manage_access ? <span>Manager</span> :
              <select className="review-field min-h-11 max-w-full rounded-control px-2 phone:text-base" disabled={pending} value={person.role ?? ''}
                onChange={event => void roster({ user_id: person.id, role: event.target.value || null })}>
                <option value="">No access</option>
                {Object.entries(roleLabels).map(([role, label]) => <option key={role} value={role}>{label}</option>)}
              </select>}
          </label>)}
        </>}
        {pending && <p className="text-sm text-muted" role="status">Working…</p>}
        {error && <p className="text-sm text-[var(--margin-rust)]" role="alert">{error}</p>}
      </div>
    </dialog>
  </>
}
