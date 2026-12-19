import { useEffect, useState } from 'react'
import { Menu } from '@base-ui/react/menu'
import { Unlink } from 'lucide-react'
import type { Session } from '../access/hosted-api'
import type { Board } from './model'
import { boardReviewHeaders, local, shared } from './share'
import { menuItem } from '../ui/menu'

type Publication = { id: string, expires_at: number, allow_download: boolean }
export type IssuedPublication = Publication & { token: string, origin: string }
export function mayPublishSlides(board: Board, session?: Session) {
  return !shared && board.role === 'editor' && (session ? board.manage_access === true : !local || board.local_author === true)
}
export function publicationRequest(board: string, session?: Session, method = 'GET', payload?: object, signal?: AbortSignal) {
  return fetch('/api/boards/' + board + '/slides', {
    method, cache: 'no-store', referrerPolicy: 'same-origin',
    headers: { ...boardReviewHeaders(board), ...(session && { 'X-Scena-CSRF': session.csrf_token }), ...(payload && { 'Content-Type': 'application/json' }) },
    body: payload && JSON.stringify(payload), signal: signal ?? AbortSignal.timeout(30_000),
  })
}
export function publishedSlidesChanged() { window.dispatchEvent(new Event('scena:published-slides')) }
export function usePublishedSlides(board: Board, session?: Session) {
  const allowed = mayPublishSlides(board, session)
  const [publication, setPublication] = useState<Publication | null>()
  useEffect(() => {
    if (!allowed) return
    const controller = new AbortController()
    function refresh() {
      void publicationRequest(board.id, session, 'GET', undefined, controller.signal).then(async response => {
        if (response.ok && !controller.signal.aborted) setPublication(await response.json())
      }).catch(() => {})
    }
    refresh()
    window.addEventListener('scena:published-slides', refresh)
    return () => { controller.abort(); window.removeEventListener('scena:published-slides', refresh) }
  }, [allowed, board.id, session])
  async function revoke() {
    const result = await publicationRequest(board.id, session, 'DELETE')
    if (!result.ok) throw Error('Could not revoke the published presentation.')
    setPublication(null)
    publishedSlidesChanged()
  }
  return { allowed, publication, revoke }
}
export function PublishedSlidesAccess({ board, session }: { board: Board, session?: Session }) {
  const { allowed, publication, revoke } = usePublishedSlides(board, session)
  if (!allowed || !publication) return null
  return <Menu.Item className={menuItem + ' gap-2'} onClick={() => {
    void revoke().catch(() => window.alert('Could not revoke the published presentation. Try again.'))
  }}><Unlink size={16} />Revoke slide link</Menu.Item>
}
