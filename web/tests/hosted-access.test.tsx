// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { AdmissionOverview } from '../src/access/hosted-api'
import { HostedApp } from '../src/access/hosted-app'

// The review client derives the resource path when the page loads.
vi.hoisted(() => {
  history.replaceState(null, '', '/reviews/proposal')
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
// jsdom has no scrolling implementation for the confirmation drawer.
Element.prototype.scrollTo = vi.fn()

const provider = { id: 'company', label: 'Company', login_url: '/login/company' }
const admin = { id: 'admin', name: 'Lee', email: 'lee@example.org', instance_admin: true }
const session = { authenticated: true, providers: [provider], user: admin, csrf_token: 'session-token' }
const directory: AdmissionOverview = {
  providers: [provider], google_workspace: true, impact: 'original',
  policy: { mode: 'domain', domain: 'example.org' },
  people: [
    { ...admin, issuer: 'company', disabled: false, admin: true, admission_source: 'member' },
    { id: 'member', name: 'Morgan', email: 'morgan@example.org', issuer: 'company',
      disabled: false, admin: false, admission_source: 'domain' },
  ],
  invitations: [], organizations: [], memberships: [], default_organization_id: null,
}

function openAdministration(...responses: Response[]) {
  history.replaceState(null, '', '/administration')
  const request = vi.fn<typeof fetch>()
  for (const response of responses) request.mockResolvedValueOnce(response)
  vi.stubGlobal('fetch', request)
  render(<HostedApp review={false} />)
  return request
}

afterEach(() => {
  cleanup()
  history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

test('a rejected provider list offers a retry without forwarding the URL fragment to sign-in', async () => {
  const user = userEvent.setup()
  history.replaceState(null, '', '/reviews/proposal?thread=heading#private')
  const signedOut = { authenticated: false, providers: [provider] }
  vi.stubGlobal('fetch', vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      ...signedOut, providers: [provider, { ...provider, login_url: 'https://other.example.org/login' }],
    }))
    .mockResolvedValueOnce(Response.json(signedOut)))
  render(<HostedApp review />)
  const retry = await screen.findByRole('button', { name: 'Try again' })
  expect(screen.queryByRole('link')).toBeNull()
  await user.click(retry)
  const link = await screen.findByRole<HTMLAnchorElement>('link', { name: 'Continue with Company' })
  const url = new URL(link.href)
  expect(url.origin).toBe(location.origin)
  expect(url.pathname).toBe('/login/company')
  expect(url.searchParams.get('return_to')).toBe('/reviews/proposal?thread=heading')
  expect(url.hash).toBe('')
})

test('organization membership alone does not open the instance directory', async () => {
  const request = openAdministration(
    Response.json({ ...session, user: { ...admin, instance_admin: false } }),
    Response.json({ organizations: [{ id: 'org', name: 'Design', role: 'member' }] }),
  )
  expect((await screen.findByRole('alert')).textContent).toContain('Administrator access is required')
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/organizations'])
  expect(screen.queryByRole('button', { name: /^Invite/ })).toBeNull()
})

async function confirmPolicyChange() {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /Sign-in & access/ }))
  await user.click(screen.getByRole('radio', { name: /Invitation only/ }))
  await user.click(screen.getByRole('button', { name: 'Review changes' }))
  const review = within(await screen.findByRole('dialog', { name: 'Review changes' }))
  expect(review.getByText('Morgan')).toBeTruthy()
  await user.click(review.getByRole('button', { name: 'Save and disable 1 account' }))
}

test('a changed admission impact requires fresh confirmation before disabling accounts', async () => {
  const user = userEvent.setup()
  const refreshed = { ...directory, impact: 'new', people: directory.people.filter(person => person.admin) }
  const request = openAdministration(
    Response.json(session), Response.json(directory), new Response(null, { status: 409 }),
    Response.json(refreshed), new Response(null, { status: 204 }),
    Response.json({ ...refreshed, policy: { mode: 'invite', domain: null } }),
  )
  await confirmPolicyChange()
  expect((await screen.findByRole('alert')).textContent).toContain('Access has changed')
  expect(request).toHaveBeenNthCalledWith(3, '/api/administration/policy', expect.objectContaining({
    method: 'POST', headers: expect.objectContaining({ 'X-Scena-CSRF': session.csrf_token }),
    body: JSON.stringify({ mode: 'invite', domain: null, impact: 'original' }),
  }))
  expect(request).toHaveBeenCalledTimes(4)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /Google Workspace/ }).checked).toBe(true)

  await user.click(screen.getByRole('radio', { name: /Invitation only/ }))
  await user.click(screen.getByRole('button', { name: 'Review changes' }))
  const review = within(await screen.findByRole('dialog', { name: 'Review changes' }))
  expect(review.queryByText('Morgan')).toBeNull()
  await user.click(review.getByRole('button', { name: 'Save changes' }))
  expect(await screen.findByText('Sign-in policy saved.')).toBeTruthy()
  expect(request).toHaveBeenNthCalledWith(5, '/api/administration/policy', expect.objectContaining({
    body: JSON.stringify({ mode: 'invite', domain: null, impact: 'new' }),
  }))
})

test('an expired session during confirmation removes the directory and returns to sign-in', async () => {
  openAdministration(Response.json(session), Response.json(directory), new Response(null, { status: 401 }),
    Response.json({ authenticated: false, providers: [{ ...provider, label: 'New provider' }] }))
  await confirmPolicyChange()
  expect(await screen.findByRole('link', { name: 'Continue with New provider' })).toBeTruthy()
  expect(screen.queryByText('Morgan')).toBeNull()
  expect(screen.queryByRole('navigation', { name: 'Administration' })).toBeNull()
})

test('a pending invitation stays out of the sign-in URL after sign-out', async () => {
  const user = userEvent.setup()
  history.replaceState(null, '', '/reviews/proposal?invite=once&thread=heading')
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} })
  const logout = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  const request = vi.fn<typeof fetch>(async path => {
    switch (path) {
      case '/api/auth/session': return Response.json(session)
      case '/api/reviews/proposal/access/redeem':
      case '/api/reviews/proposal/access/request': return Response.json({ status: 'pending' })
      case '/api/reviews/proposal': return new Response(null, { status: 404 })
      case '/api/auth/logout': return logout()
      default: throw Error('Unexpected endpoint: ' + path)
    }
  })
  vi.stubGlobal('fetch', request)
  render(<HostedApp review />)

  expect(await screen.findByRole('heading', { name: 'Request sent' })).toBeTruthy()
  expect(location.search).toBe('?thread=heading')
  expect(request).toHaveBeenNthCalledWith(2, '/api/reviews/proposal/access/redeem', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ token: 'once' }),
  }))
  expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Sign out' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Could not sign out')
  await user.click(screen.getByRole('button', { name: 'Sign out' }))
  const link = await screen.findByRole<HTMLAnchorElement>('link', { name: 'Continue with Company' })
  expect(new URL(link.href).searchParams.get('return_to')).toBe('/reviews/proposal?thread=heading')
  expect(logout).toHaveBeenCalledTimes(2)
  expect(request.mock.calls.filter(([path]) => path === '/api/reviews/proposal/access/redeem')).toHaveLength(1)
})
