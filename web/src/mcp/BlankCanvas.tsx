import { useEffect, useState } from 'react'
import { call, failure, nextOffset, rows, str } from './tools'

export type BlankProps = {
  pt: boolean
  busy: boolean
  unconfirmed: boolean
  createCanvas?: (title: string, organization: string) => void
}

export function BlankCanvas({ pt, busy, unconfirmed, createCanvas }: BlankProps) {
  const [title, setTitle] = useState('')
  const [organizations, setOrganizations] = useState(new Map<string, string>())
  const [organization, setOrganization] = useState('')
  const [offset, setOffset] = useState(0)
  const [next, setNext] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (unconfirmed) return
    let current = true
    call('list_organizations', { offset }).then(data => {
      if (!current) return
      const page = new Map<string, string>()
      for (const row of rows(data.organizations)) {
        if (row.role !== 'member' && row.role !== 'admin' && row.role !== 'owner') continue
        const id = str(row.id)
        const name = str(row.name)
        if (!id || !name) throw new Error('Invalid organization.')
        page.set(id, name)
      }
      const more = nextOffset(data.next_offset, offset)
      setOrganizations(previous => new Map([...previous, ...page]))
      if (!offset && !more && page.size === 1) setOrganization([...page.keys()][0]!)
      setNext(more)
      setLoading(false)
    }).catch(reason => {
      if (current) setError(failure(reason))
    })
    return () => { current = false }
  }, [offset, unconfirmed])

  if (unconfirmed) return <p role="alert">{pt
    ? 'Criação sem confirmação. Verifique a lista de canvases antes de criar outro.'
    : 'Creation unconfirmed. Check Canvases before creating another.'}</p>
  if (error) return <p role="alert">{error}</p>
  const name = title.trim()
  const invalid = new TextEncoder().encode(name).length > 200 || /\p{Cc}/u.test(name)
  return <>
    <label className="grid gap-1">
      <strong>{pt ? 'Título' : 'Title'}</strong>
      <input disabled={busy} value={title} onChange={event => setTitle(event.target.value)} />
      {invalid && <small role="alert">{pt ? 'Use até 200 bytes sem caracteres de controle.'
        : 'Use up to 200 bytes without control characters.'}</small>}
    </label>
    <label className="grid min-w-0 gap-1">
      <strong>{pt ? 'Organização' : 'Organization'}</strong>
      <select className="min-w-0" value={organization} disabled={busy || !organizations.size}
        onChange={event => setOrganization(event.target.value)}>
        <option value="">{pt ? 'Selecione uma organização' : 'Choose an organization'}</option>
        {[...organizations].map(([id, label]) => <option key={id} value={id}>{label} · {id}</option>)}
      </select>
    </label>
    {loading ? <small role="status">{pt ? 'Carregando…' : 'Loading…'}</small>
      : next !== null ? <button disabled={busy} onClick={() => { setLoading(true); setOffset(next) }}>
        {pt ? 'Mais organizações' : 'Load more organizations'}
      </button> : !organizations.size && <small>{pt ? 'Você precisa participar de uma organização.'
        : 'Join an organization to create a canvas.'}</small>}
    <div className="delivery flex justify-end">
      <button className="primary" disabled={busy || !name || invalid || !organizations.has(organization)}
        onClick={() => createCanvas?.(name, organization)}>
        {pt ? 'Criar canvas privado' : 'Create private canvas'}
      </button>
    </div>
  </>
}
