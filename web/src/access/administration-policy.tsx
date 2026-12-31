import { instanceName } from '../instance'
import { ArrowRight } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button, TextField } from '../ui/controls'
import type { AdmissionOverview, AdmissionPolicy } from './hosted-api'
import { Actions, DrawerTitle, Note, Pair, plural, validDomain, type Controls } from './administration-controls'
import { Profile } from './administration-directory'
import { revocation } from './administration-details'

const modes = { invite: 'Invitation only', domain: 'Google Workspace', open: 'Open sign-in' }
const descriptions = {
  invite: 'New people need an invitation from an administrator.',
  domain: 'Managed accounts from this domain can join. You can still invite others.',
  open: 'Anyone who signs in through a configured provider can create an account.',
}
const normalized = (policy: AdmissionPolicy) => policy.domain?.trim().toLowerCase() ?? ''
const name = (policy: AdmissionPolicy) => policy.mode === 'domain' ? normalized(policy) : modes[policy.mode]

export function policyChanged(current: AdmissionPolicy, draft: AdmissionPolicy) {
  return current.mode !== draft.mode || draft.mode === 'domain' && normalized(current) !== normalized(draft)
}

function affected(data: AdmissionOverview, draft: AdmissionPolicy) {
  return data.policy.mode === 'domain' && policyChanged(data.policy, draft)
    ? data.people.filter(person => !person.disabled && person.admission_source === 'domain') : []
}

function consequence(count: number) {
  return count === 1 ? '1 person will lose access' : count + ' people will lose access'
}

export function PolicyForm({ data, draft, update, review, busy }: {
  data: AdmissionOverview, draft: AdmissionPolicy, update: (next?: AdmissionPolicy) => void, review: () => void, busy: boolean,
}) {
  const [invalid, setInvalid] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const changed = policyChanged(data.policy, draft)
  const count = affected(data, draft).length
  const noGoogle = !data.google_workspace
  return <form className="admin-policy" onSubmit={event => {
    event.preventDefault()
    if (!changed || busy) return
    if (draft.mode === 'domain' && !validDomain(normalized(draft))) {
      setInvalid(true)
      input.current?.focus()
      return
    }
    review()
  }}>
    <p>Current policy · <strong>{name(data.policy)}</strong></p>
    <h3 id="policy-title">Who can join {instanceName}?</h3>
    <div className="admin-options" role="radiogroup" aria-labelledby="policy-title">
      {(Object.keys(modes) as AdmissionPolicy['mode'][]).map(mode => <div className="admin-option" key={mode}>
        <label>
          <input type="radio" name="policy" checked={draft.mode === mode} disabled={mode === 'domain' && noGoogle}
            onChange={() => { setInvalid(false); update({ ...draft, mode }) }} />
          <span><strong>{modes[mode]}</strong><small>{mode === 'domain' && noGoogle
            ? 'Configure Google sign-in to allow managed accounts.' : descriptions[mode]}</small></span>
        </label>
        {mode === 'domain' && draft.mode === mode && <div className="admin-domain">
          <label className="admin-label">Workspace domain
            <TextField ref={input} placeholder="example.org" autoComplete="off" autoCapitalize="off"
              disabled={noGoogle} spellCheck={false} value={draft.domain ?? ''} aria-invalid={invalid}
              aria-describedby={invalid ? 'admin-invalid' : undefined}
              onChange={event => { setInvalid(false); update({ mode, domain: event.target.value }) }} />
          </label>
          {invalid && <span className="admin-error" role="alert" id="admin-invalid">Enter a domain like example.org, without @ or https://.</span>}
        </div>}
      </div>)}
    </div>
    <Note>Sign-in lets people create an account. Manage automatic membership separately in Organizations.</Note>
    {count > 0 ? <Note warning><strong>{consequence(count)}.</strong> Review the affected accounts before saving.</Note>
      : changed && draft.mode === 'open' && <Note warning>New accounts will no longer need an invitation.</Note>}
    <div className="admin-policy-actions">
      {changed && <Button size="form" type="button" onClick={() => { setInvalid(false); update() }}>Discard</Button>}
      <Button size="form" variant="primary" type="submit" disabled={!changed || busy}>Review changes <ArrowRight size={18} aria-hidden /></Button>
    </div>
  </form>
}

export function PolicyReview({ data, draft, busy, close, error, save }: Controls & {
  data: AdmissionOverview, draft: AdmissionPolicy,
}) {
  const people = affected(data, draft)
  const count = people.length
  const accounts = plural(count, 'account')
  return <>
    <DrawerTitle busy={busy}>Review changes</DrawerTitle>
    <div className="admin-rule">
      <Pair label="Current policy">{name(data.policy)}</Pair>
      <Pair label="New policy">{name(draft)}</Pair>
    </div>
    {draft.mode === 'open' && <p className="admin-block">{descriptions.open}</p>}
    {count ? <div className="admin-stack">
      <h3 className="admin-error">{consequence(count)}</h3>
      {people.map(person => <Profile key={person.id} person={person} />)}
      <p>{count === 1 ? 'This account relies' : 'These accounts rely'} on {name(data.policy)}. {revocation}</p>
      <Note>You can restore individual access in People.</Note>
    </div> : <Note>Everyone with an active account keeps access.</Note>}
    <Actions label={count ? 'Save and disable ' + accounts : 'Save changes'} critical={!!count}
      busy={busy} error={error} cancel={close} confirm={() => save({
        path: '/policy', payload: { mode: draft.mode, domain: draft.mode === 'domain' ? normalized(draft) : null, impact: data.impact },
        message: count ? 'Policy saved. ' + accounts + ' disabled.' : 'Sign-in policy saved.',
      })} />
  </>
}
