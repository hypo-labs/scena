import { Menu } from '@base-ui/react/menu'
import { menuItem, menuPopup } from '../ui/menu'
import { ScanEye } from 'lucide-react'
import type { CSSProperties } from 'react'
import { Icon } from '../ui/review-controls'
import { fitCamera, visibleBounds } from './geometry'
import { personColor, personName } from './marks'
import type { Camera, CanvasObject, Presence } from './model'

export function viewFor(person: Presence, objects: Map<string, CanvasObject>, width: number, height: number): Camera | undefined {
  if (!person.agent) return person.camera
  const targets = (person.selection ?? []).flatMap(id => {
    const object = objects.get(id)
    return object ? [visibleBounds(object, objects)] : []
  })
  const { x, y } = person
  if (x !== undefined && y !== undefined && !targets.some(b => b.x <= x && x <= b.x + b.w && b.y <= y && y <= b.y + b.h)) {
    const zoom = person.camera?.zoom ?? 1
    return { x: x - width / (2 * zoom), y: y - height / (2 * zoom), zoom }
  }
  return targets.length ? fitCamera(targets, width, height) : person.camera
}

function activityOf(person: Presence) {
  return person.activity || (person.busy ? 'Working' : person.listening ? 'Listening for requests'
    : person.selection?.length ? 'Selection shared' : 'Connected')
}

export function Participants({ people, width, follow, toggle }: {
  width: number
  people: Presence[], follow?: string, toggle: (session: string) => void
}) {
  if (!people.length) return null
  const rank = (person: Presence) => person.agent ? (person.busy ? 0 : 1) : 2
  const ordered = [...people].sort((a, b) => rank(a) - rank(b))
  // Keep the active agent visible, even when a collaborator has a long name.
  const budget = width <= 850 ? width - 16 : width - 560
  let remaining = budget - 48
  let shown = 0
  for (const person of ordered) {
    const slot = person.agent ? Math.min(340, Math.max(196, width * .18 + 82)) : 48
    if (shown && remaining < slot) break
    remaining -= slot
    shown++
  }
  const more = ordered.slice(shown)
  return <div className="canvas-people" aria-label="Present on canvas">
    {ordered.slice(0, shown).map(person => {
      const following = follow === person.session
      const name = personName(person)
      const activity = activityOf(person)
      const action = (following ? 'Stop following ' : 'Follow ') + name
      return <button type="button" key={person.session} className="review-button canvas-person" data-agent={person.agent || undefined}
        aria-pressed={following} disabled={!person.camera && !person.agent}
        style={{ '--collaborator': personColor(person) } as CSSProperties}
        aria-label={action} title={action + ' · ' + activity} onClick={() => toggle(person.session)}>
        {person.agent ? <>
          <span className="agent-avatar"><Icon name="agent" />
            {person.busy && <span className="agent-busy" role="img" aria-label="Working" />}</span>
          <span className="agent-details"><strong>{name}</strong><span aria-live="polite">{activity}</span></span>
          <ScanEye aria-hidden="true" size={18} strokeWidth={1.55} />
        </> : <span className="canvas-person-initials">
          {name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()}
        </span>}
      </button>
    })}
    {!!more.length && <Menu.Root>
      <Menu.Trigger className="review-button canvas-more-people" aria-label={`Show ${more.length} more participants`}>+{more.length}</Menu.Trigger>
      <Menu.Portal><Menu.Positioner data-ui side="bottom" align="end" sideOffset={6} className="z-20">
        <Menu.Popup className={menuPopup + ' max-h-[min(60dvh,24rem)] overflow-auto'}>
          {more.map(person => <Menu.Item key={person.session} className={menuItem + ' gap-2'}
            disabled={!person.camera && !person.agent} onClick={() => toggle(person.session)}
            aria-label={(follow === person.session ? 'Stop following ' : 'Follow ') + personName(person)}>
            {person.agent && <Icon name="agent" />}
            <span className="min-w-0"><strong>{personName(person)}</strong>
              <span className="block text-xs text-muted">{activityOf(person)}</span></span>
            {follow === person.session && <Icon name="check" />}
          </Menu.Item>)}
        </Menu.Popup>
      </Menu.Positioner></Menu.Portal>
    </Menu.Root>}
  </div>
}
