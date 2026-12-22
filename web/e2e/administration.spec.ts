import { expect, test, type Page } from '@playwright/test'
import type { AdmissionOverview } from '../src/access/hosted-api'
import { withBoard } from './canvas-fixture'

async function setup(page: Page, origin: string, admin = true) {
  const owner = { id: '0', name: 'Alex Morgan', email: 'alex@example.org', issuer: 'test', disabled: false }
  const data: AdmissionOverview = {
    providers: [
      { id: 'google', label: 'Google', login_url: '/login/google' },
      { id: 'other', label: 'Other', login_url: '/login/other' },
    ],
    google_workspace: true,
    impact: 'current-impact',
    policy: { mode: 'domain', domain: 'example.org' },
    people: [
      { ...owner, admin, admission_source: 'member' },
      { ...owner, id: '1', name: 'Beatriz Lima', email: 'bia@example.org', admin: false, admission_source: 'domain' },
      { ...owner, id: '2', name: 'Daniel Park', email: null, admin: false, disabled: true, admission_source: 'member' },
    ],
    invitations: [],
  }
  const response = await page.request.get(origin)
  const body = (await response.text()).replace('content="hosted"', 'content="authenticated"')
  for (const path of ['/', '/administration']) {
    await page.route(origin + path, route => route.fulfill({ response, body }))
  }
  await page.route('**/api/auth/session', route => route.fulfill({ json: {
    providers: data.providers, authenticated: true, user: { ...owner, instance_admin: admin }, csrf_token: 'test-token',
  } }))
  await page.route('**/api/organizations', route => route.fulfill({ json: { organizations: [] } }))
  await page.route('**/api/administration', route => route.fulfill({ json: data }))
  return data
}

async function expectDrawer(page: Page, title: string) {
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  await expect(dialog).toBeVisible()
  await expect(page.locator('.identity-backdrop')).toHaveCSS('backdrop-filter', 'blur(5px)')
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  return dialog
}

test('shares the account menu and theme with Home, and protects the last administrator', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin)
    data.invitations.push({ id: 'mobile', email: 'new@example.org', provider: 'google',
      expires_at: Math.floor(Date.now() / 1000) + 604800, revoked_at: null, used_at: null })
    await page.goto(origin)
    await page.getByRole('button', { name: /Account ·/ }).click()
    await page.getByRole('menuitem', { name: 'Administration' }).click()
    await expect(page.locator('.catalog-context')).toHaveText(new URL(origin).host)
    await page.getByRole('button', { name: /Color theme/ }).click()
    await page.getByRole('menuitemradio', { name: 'Dark' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    for (const width of [1024, 768, 600, 390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await expect.poll(() => page.locator('.catalog').evaluate(el => el.scrollWidth)).toBe(width)
      await expect(page.getByRole('button', { name: /^Invite/ })).toHaveCSS('height', '44px')
      await expect(page.getByRole('navigation', { name: 'Administration' })).toHaveCSS('height', '48px')
    }
    const row = page.getByRole('button', { name: /Alex Morgan.*Administrator/ })
    await row.click()
    const dialog = await expectDrawer(page, 'Alex Morgan')
    await expect(dialog).toContainText('last active administrator')
    await expect(dialog.getByRole('button', { name: /Disable access/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(row).toBeFocused()
    await page.getByRole('link', { name: /All artifacts/ }).click()
    await expect(page).toHaveURL(origin + '/')
    await expect(page.getByRole('button', { name: /Color theme · Dark/ })).toBeVisible()
  })
})

test('hides administration from members, including on direct navigation', async ({ page, request }) => {
  await withBoard(request, async origin => {
    await setup(page, origin, false)
    await page.goto(origin + '/administration')
    await expect(page.getByRole('alert')).toContainText('Administrator access is required.')
    await expect(page.getByRole('button', { name: /^Invite/ })).toHaveCount(0)
    await page.getByRole('button', { name: /Account ·/ }).click()
    await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Administration' })).toHaveCount(0)
  })
})

test('filters people and checks the expected role before a confirmed write', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin)
    const member = data.people[1]!
    let writes = 0
    await page.route('**/api/administration/people/1', route => {
      expect(route.request().headers()['x-scena-csrf']).toBe('test-token')
      expect(route.request().postDataJSON()).toEqual({ admin: true, disabled: false, expected: { admin: false, disabled: false } })
      writes++
      member.admin = true
      member.admission_source = 'member'
      return route.fulfill({ status: 204 })
    })
    await page.goto(origin + '/administration')
    await page.getByLabel('Search people').fill('BIA@')
    await page.getByLabel('Filter people').selectOption('Disabled')
    await page.getByRole('button', { name: 'Clear search and filter' }).click()
    await page.getByLabel('Filter people').selectOption('Workspace')
    await expect(page.getByText('1 result · Workspace')).toBeVisible()
    await page.getByRole('button', { name: /Beatriz Lima/ }).click()
    await page.getByRole('button', { name: /Make administrator/ }).click()
    const dialog = await expectDrawer(page, 'Make administrator?')
    await expect(dialog).toContainText('Access becomes individual')
    expect(writes).toBe(0)
    await dialog.getByRole('button', { name: 'Make administrator' }).click()
    await expect(page.getByText('No matches')).toBeVisible()
    expect(writes).toBe(1)
    await page.getByLabel('Filter people').selectOption('Administrators')
    await expect(page.getByRole('button', { name: /Beatriz Lima.*Administrator/ })).toBeVisible()
  })
})

test('creates a one-time invitation, protects its link, and confirms revocation', async ({ page, request }) => {
  await withBoard(request, async origin => {
    await page.setViewportSize({ width: 390, height: 844 })
    const data = await setup(page, origin)
    const email = 'new@example.org'
    const link = origin + '/auth/invite/sample'
    const item = { id: 'new', email, provider: 'other', expires_at: Math.floor(Date.now() / 1000) + 604800, revoked_at: null, used_at: null }
    await page.route('**/api/administration/invitations', route => {
      expect(route.request().postDataJSON()).toEqual({ email, provider: 'other' })
      data.invitations.push(item)
      return route.fulfill({ json: { url: link } })
    })
    await page.route('**/api/administration/invitations/new', route => {
      data.invitations[0]!.revoked_at = Math.floor(Date.now() / 1000)
      return route.fulfill({ status: 204 })
    })
    await page.goto(origin + '/administration')
    await page.getByRole('button', { name: /^Invite/ }).click()
    const invite = await expectDrawer(page, 'Invite someone')
    await invite.getByLabel('Email address').fill(email)
    await invite.getByLabel('Sign-in provider').selectOption('Other')
    await invite.getByRole('button', { name: 'Create invitation' }).click()
    const ready = await expectDrawer(page, 'Invitation ready')
    await expect(ready.getByLabel('One-time link')).toHaveValue(link)
    await page.mouse.click(10, 10)
    await ready.getByRole('button', { name: 'Copy link' }).click()
    await expect(ready.getByText(/Copied|Link selected/)).toBeVisible()
    await ready.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('input[readonly]')).toHaveCount(0)
    await page.getByRole('button', { name: /^Invitations/ }).click()
    await page.getByLabel('Filter invitations').selectOption('Pending')
    await page.getByRole('button', { name: /new@example.org/ }).click()
    await page.getByRole('button', { name: /Revoke invitation/ }).click()
    const revoke = await expectDrawer(page, 'Revoke invitation?')
    await revoke.getByRole('button', { name: 'Revoke invitation' }).click()
    await expect(page.getByText('No matches')).toBeVisible()
    await page.getByLabel('Filter invitations').selectOption('Revoked')
    await expect(page.getByRole('button', { name: /new@example.org.*Revoked/ })).toBeVisible()
  })
})

test('reviews affected accounts, guards unsaved edits, and refreshes stale policy changes', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin)
    await page.route('**/api/administration/policy', route => {
      expect(route.request().postDataJSON()).toEqual({ mode: 'invite', domain: null, impact: 'current-impact' })
      data.policy = { mode: 'open', domain: null }
      return route.fulfill({ status: 409 })
    })
    await page.goto(origin + '/administration')
    await page.getByRole('button', { name: 'Sign-in & access' }).click()
    await page.getByLabel('Workspace domain').fill('https://example.org')
    await page.getByRole('button', { name: 'Review changes' }).click()
    await expect(page.getByText(/Enter a domain/)).toBeVisible()
    await page.getByRole('radio', { name: /Invitation only/ }).check()
    await page.getByRole('link', { name: /All artifacts/ }).click()
    const discard = await expectDrawer(page, 'Discard changes?')
    await discard.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Review changes' }).click()
    const review = await expectDrawer(page, 'Review changes')
    await expect(review).toContainText('Beatriz Lima')
    await review.getByRole('button', { name: 'Save and disable 1 account' }).click()
    await expect(page.getByRole('alert')).toContainText('Access has changed')
    await expect(page.getByRole('radio', { name: /Open sign-in/ })).toBeChecked()
    await expect(page.getByRole('button', { name: 'Review changes' })).toBeDisabled()
  })
})

test('rejects a malformed invitation response and preserves a valid link if refresh fails', async ({ page, request }) => {
  await withBoard(request, async origin => {
    await setup(page, origin)
    let first = true
    await page.route('**/api/administration/invitations', async route => {
      if (first) {
        first = false
        return route.fulfill({ json: { url: 'https://other.example.org/auth/invite/invalid' } })
      }
      await page.route('**/api/administration', refresh => refresh.fulfill({ status: 500 }))
      return route.fulfill({ json: { url: '/auth/invite/valid' } })
    })
    await page.goto(origin + '/administration')
    async function create() {
      await page.getByRole('button', { name: /^Invite/ }).click()
      await page.getByLabel('Email address').fill('recipient@example.org')
      await page.getByRole('button', { name: 'Create invitation' }).click()
    }
    await create()
    await expect(page.getByRole('alert')).toContainText('Could not retrieve the link')
    await expect(page.getByLabel('One-time link')).toHaveCount(0)
    await create()
    const dialog = await expectDrawer(page, 'Invitation ready')
    await expect(dialog.getByRole('alert')).toContainText('Could not load')
    await expect(dialog.getByLabel('One-time link')).toHaveValue(origin + '/auth/invite/valid')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByRole('alert')).toContainText('Could not load')
    await expect(page.locator('input[readonly]')).toHaveCount(0)
  })
})

test('refreshes the session and clears privileged data after self-demotion', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin)
    data.people[1]!.admin = true
    await page.route('**/api/administration/people/0', async route => {
      expect(route.request().postDataJSON()).toEqual({ admin: false, disabled: false, expected: { admin: true, disabled: false } })
      await page.route('**/api/auth/session', session => session.fulfill({ json: {
        providers: data.providers, authenticated: true, user: { ...data.people[0], instance_admin: false }, csrf_token: 'test-token',
      } }))
      return route.fulfill({ status: 204 })
    })
    await page.goto(origin + '/administration')
    await page.getByRole('button', { name: /Alex Morgan.*Administrator/ }).click()
    await page.getByRole('button', { name: /Remove admin role/ }).click()
    const dialog = await expectDrawer(page, 'Remove admin role?')
    await expect(dialog.getByRole('alert')).toContainText('lose access to Administration')
    await dialog.getByRole('button', { name: 'Remove admin role' }).click()
    await expect(page.getByRole('alert')).toContainText('Administrator access is required.')
    await expect(page.getByText('Beatriz Lima')).toHaveCount(0)
    await page.getByRole('button', { name: /Account ·/ }).click()
    await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Administration' })).toHaveCount(0)
  })
})
