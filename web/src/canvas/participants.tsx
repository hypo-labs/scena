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

export function Participants({ people, follow, toggle }: {
  people: Presence[], follow?: string, toggle: (session: string) => void
}) {
  return <div className="canvas-people" aria-label="Present on canvas">
    {people.map(person => {
      const following = follow === person.session
      const name = personName(person)
      const activity = person.activity || (person.listening ? 'Listening for requests' : person.selection?.length ? 'Selection shared' : 'Connected')
      const action = (following ? 'Stop following ' : 'Follow ') + name
      return <button type="button" key={person.session} className="canvas-person" data-agent={person.agent || undefined}
        aria-pressed={following} disabled={!person.camera && !person.agent}
        style={{ '--collaborator': personColor(person) } as CSSProperties}
        aria-label={action} title={[action, person.activity].filter(Boolean).join(' · ')} onClick={() => toggle(person.session)}>
        {person.agent ? <>
          <span className="agent-avatar"><Icon name="agent" />
            {person.busy && <span className="agent-busy" role="img" aria-label="Working" />}</span>
          <span className="agent-details"><strong>{name}</strong><span aria-live="polite">{activity}</span></span>
          <ScanEye aria-hidden="true" size={18} strokeWidth={1.55} />
        </> : name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()}
      </button>
    })}
  </div>
}
