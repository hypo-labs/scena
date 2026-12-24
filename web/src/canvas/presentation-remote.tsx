import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, RotateCcw, X } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import { requestId } from '../request-id'
import type { Board, Presence, SlideCommand } from './model'
import { slideTitle } from './slide-model'

export type Pairing = { target: string, key: string, id: string }

export function PresentationRemote({ board, people, pairing, send, close }: {
  board: Board, people: Presence[], pairing: Pairing, send: (command: SlideCommand) => void, close: () => void,
}) {
  const participant = people.find(person => person.session === pairing.target)
  const host = participant?.presentation?.pair_id === pairing.id ? participant : undefined
  const frame = board.objects.find(item => item.id === host?.presentation?.frame)
  const [sent, setSent] = useState(false)
  useEffect(() => {
    if (!sent) return
    const timeout = window.setTimeout(() => setSent(false), 350)
    return () => window.clearTimeout(timeout)
  }, [sent])
  function command(action: SlideCommand['action']) {
    send({ id: requestId(), target: pairing.target, pair_key: pairing.key, action })
    setSent(true)
  }
  return <section className="presentation-remote" aria-label="Presentation remote">
    <header><strong>Presentation remote</strong><button className={buttonClass} aria-label="Close remote" onClick={close}><X /></button></header>
    <div className="presentation-remote-main">
      <h2 className="review-heading m-0 [overflow-wrap:anywhere]">{frame ? slideTitle(frame) : participant ? 'Pairing ended' : 'Waiting for presenter'}</h2>
      {host?.presentation && <p>Reveal step {host.presentation.step}</p>}
      <div className="presentation-remote-actions">
        <button className={buttonClass} aria-label="Previous slide or reveal" disabled={!host || sent} onClick={() => command('back')}><ChevronLeft />Back</button>
        <button className={buttonClass} aria-label="Next slide or reveal" disabled={!host || sent} onClick={() => command('next')}>Next<ChevronRight /></button>
      </div>
      <button className={buttonClass} disabled={!host || sent} onClick={() => command('restart')}><RotateCcw />Restart</button>
    </div>
  </section>
}
