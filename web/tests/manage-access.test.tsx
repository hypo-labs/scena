// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { AccessOverview } from '../src/access/hosted-api'
import { ManageAccess } from '../src/access/manage-access'
import { installDialogMethods } from './dialog'

beforeAll(installDialogMethods)
beforeAll(() => {
  Element.prototype.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
  return () => {
    Reflect.deleteProperty(Element.prototype, 'scrollTo')
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  }
})

const overview: AccessOverview = {
  organization_id: 'org', organization_name: 'Design', audience: 'specific', organization_role: 'viewer',
  people: [], requests: [], invitations: [], publication: null, can_publish_publicly: true,
}
const lee = { id: 'lee', name: 'Lee', email: 'lee@example.org' }
const sam = { id: 'sam', name: 'Sam', email: 'sam@example.org' }
const session = {
  user: { id: 'owner', name: 'Morgan', email: null, instance_admin: true }, csrf_token: 'session-token',
  providers: [{ id: 'company', label: 'Company', login_url: '/login' }],
}
const review = { title: 'Proposal', revision: 'first' }
const button = (name: string) => screen.getByRole('button', { name })

function openAccess(initial: AccessOverview, resourcePath = '/reviews/proposal') {
  const user = userEvent.setup()
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(initial))
  vi.stubGlobal('fetch', request)
  const onAccessChanged = vi.fn()
  const account = { session, onSessionEnded: vi.fn() }
  const props = { account, resourcePath, phone: false, onAccessChanged, onClose: vi.fn() }
  const view = render(<ManageAccess {...props} {...review} />)
  return {
    user, request, onAccessChanged, onSessionEnded: account.onSessionEnded,
    updateReview: (next: typeof review) => view.rerender(<ManageAccess {...props} {...next} />),
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('an older access refresh cannot restore a request after approval', async () => {
  const pending: AccessOverview = { ...overview, requests: [{ id: 'pending', person: lee, invited_role: 'viewer' }] }
  const { user, request } = openAccess(pending)
  const approve = await screen.findByRole('button', { name: 'Approve request from Lee' })
  let finish = () => {}
  request.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(Response.json(pending)) }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ ...overview, people: [{ ...lee, role: 'viewer', manage_access: false }] }))

  fireEvent.focus(window)
  await user.click(approve)
  expect(request).toHaveBeenCalledWith('/api/reviews/proposal/access/requests/pending', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ decision: 'approve', role: 'viewer' }),
  }))
  await screen.findByText('No pending requests.')
  await act(async () => { finish() })
  expect(button('Direct access for Lee · Viewer')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Approve request from Lee' })).toBeNull()
})

test('a refreshed directory selection excludes new grants and pending requests before granting Editor', async () => {
  const { user, request } = openAccess(overview)
  const pat = { id: 'pat', name: 'Pat', email: null }
  const updated = {
    ...overview, requests: [{ id: 'pending', person: sam }],
    people: [{ ...lee, role: 'viewer', manage_access: true }],
  }
  request.mockResolvedValueOnce(Response.json({ people: [lee, sam, pat] }))
    .mockResolvedValueOnce(Response.json(updated))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ ...updated, people: [...updated.people, { ...pat, role: 'editor', manage_access: false }] }))
  await user.click(await screen.findByRole('button', { name: 'Add people' }))
  for (const person of await screen.findAllByRole('checkbox')) await user.click(person)
  await user.selectOptions(screen.getByRole('combobox', { name: 'Role for selected people' }), 'editor')
  expect(screen.getByText('3 selected')).toBeTruthy()
  fireEvent.focus(window)
  await screen.findByText('1 selected')
  expect(screen.getByRole('checkbox', { name: 'Pat' })).toHaveProperty('checked', true)
  await user.click(button('Grant access'))
  expect(request).toHaveBeenCalledWith('/api/reviews/proposal/access/grants', expect.objectContaining({
    method: 'POST', headers: expect.objectContaining({ 'X-Scena-CSRF': session.csrf_token }),
    body: JSON.stringify({ people: ['pat'], role: 'editor', manage_access: false }),
  }))
  expect(await screen.findByRole('button', { name: 'Direct access for Pat · Editor' })).toBeTruthy()
  expect(button('Direct access for Lee · Viewer')).toBeTruthy()
  expect(button('Approve request from Sam')).toBeTruthy()
})

test('a publication conflict requires confirmation of the new revision and title', async () => {
  const { user, request, onAccessChanged, updateReview } = openAccess(overview)
  const next = { title: 'Revised proposal', revision: 'second' }
  request.mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ ...overview, publication: { ...next, url: '/public/approved' } }))

  await user.click(await screen.findByRole('button', { name: 'Publish current revision' }))
  updateReview(next)
  await user.click(button('Publish revision'))
  expect(request).toHaveBeenNthCalledWith(2, '/api/reviews/proposal/access/publication', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ revision: review.revision, title: review.title }),
  }))
  expect((await screen.findByRole('alert')).textContent).toContain('Review the latest revision')
  expect(onAccessChanged).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Publish revision' })).toBeNull()

  await user.click(button('Publish current revision'))
  expect(screen.getByText(/Revision second/).textContent).toContain(next.title)
  expect(request).toHaveBeenCalledTimes(2)
  await user.click(button('Publish revision'))
  expect(request).toHaveBeenNthCalledWith(3, '/api/reviews/proposal/access/publication', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ revision: next.revision, title: next.title }),
  }))
  expect(await screen.findByRole('button', { name: 'Copy public link' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Publish current revision' })).toBeNull()
})

test('canvas sharing keeps the approval action available until all included artifacts can be shared', async () => {
  const canvas = { ...overview, can_publish_publicly: false }
  const { user, request, onAccessChanged } = openAccess({ ...canvas, needs_artifact_approval: true }, '/boards/launch')
  request.mockResolvedValueOnce(new Response(null, { status: 422 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(canvas))
  await user.click(await screen.findByRole('button', { name: 'Enable artifact sharing' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Manage access to each included artifact')
  expect(onAccessChanged).not.toHaveBeenCalled()
  expect(screen.queryByRole('heading', { name: 'Public link' })).toBeNull()
  await user.click(button('Enable artifact sharing'))
  expect(request).toHaveBeenNthCalledWith(3, '/api/boards/launch/access/artifacts', expect.objectContaining({ method: 'POST' }))
  expect(await screen.findByText('Artifact sharing enabled.')).toBeTruthy()
  expect(onAccessChanged).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Enable artifact sharing' })).toBeNull()
})

test('a canvas invitation stays in the form until its link points to the current canvas', async () => {
  const canvas = { ...overview, can_publish_publicly: false }
  const { user, request, onAccessChanged } = openAccess(canvas, '/boards/launch')
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Clipboard unavailable'))
  const url = '/boards/launch?invite=approved'
  request.mockResolvedValueOnce(Response.json({ people: [] }))
    .mockResolvedValueOnce(Response.json({ url: '/boards/launch-other?invite=other' }))
    .mockResolvedValueOnce(Response.json({ url }))
    .mockResolvedValueOnce(Response.json(canvas))

  await user.click(await screen.findByRole('button', { name: 'Add people' }))
  await screen.findByText('No more people are available in the directory.')
  expect(screen.queryByRole('option', { name: 'Sign-in and review invitation' })).toBeNull()
  await user.selectOptions(screen.getByRole('combobox', { name: 'Grant access through' }), 'invite')
  const email = screen.getByRole('textbox', { name: 'Email' })
  await user.type(email, sam.email)
  await user.selectOptions(screen.getByRole('combobox', { name: 'Invitation role' }), 'commenter')
  await user.click(button('Create invitation'))
  expect((await screen.findByRole('alert')).textContent).toContain('Could not update access')
  expect(onAccessChanged).not.toHaveBeenCalled()
  expect(copy).not.toHaveBeenCalled()
  expect(email).toHaveProperty('value', sam.email)
  expect(screen.queryByRole('textbox', { name: 'Invitation link' })).toBeNull()

  await user.click(button('Create invitation'))
  expect(request).toHaveBeenNthCalledWith(4, '/api/boards/launch/access/invitations', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ email: sam.email, role: 'commenter' }),
  }))
  expect(copy).toHaveBeenCalledExactlyOnceWith(location.origin + url)
  const link = await screen.findByRole('textbox', { name: 'Invitation link' })
  expect(link).toHaveProperty('value', location.origin + url)
  expect(link).toHaveProperty('readOnly', true)
})

test.each([401, 403, 404])('a failed invitation revocation reports loss of access to the host (%i)', async status => {
  const invitation = { id: 'invitation', email: sam.email, role: 'viewer' } as const
  const { user, request, onSessionEnded, onAccessChanged } = openAccess({ ...overview, invitations: [invitation] })
  request.mockResolvedValueOnce(new Response(null, { status }))
  await user.click(await screen.findByRole('button', { name: 'Revoke' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Could not update access')
  expect(request).toHaveBeenCalledWith('/api/reviews/proposal/access/invitations/invitation', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ action: 'revoke' }),
  }))
  expect(onSessionEnded).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
  expect(onAccessChanged).toHaveBeenCalledTimes(status === 401 ? 0 : 1)
  expect(screen.getByText(sam.email)).toBeTruthy()
})

test('removal confirmation closes when a refresh leaves only inherited access', async () => {
  const inherited = {
    ...lee, role: null, manage_access: false, inherited_role: 'viewer' as const,
    canvas_sources: [{ role: 'commenter' as const, title: 'Launch' }],
  }
  const shared: AccessOverview = { ...overview, audience: 'organization', people: [inherited] }
  const { user, request } = openAccess({ ...shared, people: [{ ...inherited, role: 'editor', manage_access: true }] })
  request.mockResolvedValueOnce(Response.json(shared))
    .mockResolvedValueOnce(Response.json({ ...shared, people: [{ ...inherited, role: 'viewer' }] }))

  await user.click(await screen.findByRole('button', { name: 'Direct access for Lee · Editor' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Remove direct access' }))
  const confirm = screen.getByRole('group', { name: 'Remove direct access' })
  expect(confirm.textContent).toContain('keep Commenter access through the canvas “Launch”')
  expect(confirm.textContent).toContain('lose permission to manage access')
  fireEvent.focus(window)
  await user.click(await screen.findByText('Inherited access (1)'))
  expect(screen.queryByRole('group', { name: 'Remove direct access' })).toBeNull()
  expect(await screen.findByRole('button', { name: 'Direct access for Lee · Grant access' })).toBeTruthy()
  expect(screen.getByText(/Commenter through the canvas “Launch”/).textContent).toContain('Viewer through Design')
  // A later grant to the same account must require a new removal confirmation.
  fireEvent.focus(window)
  await screen.findByRole('button', { name: 'Direct access for Lee · Viewer' })
  expect(screen.queryByRole('group', { name: 'Remove direct access' })).toBeNull()
})
