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
    invitations: [], organizations: [], memberships: [], default_organization_id: null,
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
      expires_at: Math.floor(Date.now() / 1000) + 604800, revoked_at: null, used_at: null, organization_id: null, organization_name: null, review_invitation: false })
    await page.goto(origin)
    const account = page.getByRole('button', { name: /Account ·/ })
    await expect(account).toHaveCSS('border-radius', '9px')
    await expect(account.getByText('AM')).toHaveCSS('border-radius', '9px')
    await account.click()
    await page.getByRole('menuitem', { name: 'Administration' }).click()
    await expect(page.locator('.catalog-context')).toHaveText(new URL(origin).host)
    await page.getByRole('button', { name: /Color theme/ }).click()
    await page.getByRole('menuitemradio', { name: 'Dark' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    for (const width of [1024, 768, 600, 390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await expect.poll(() => page.locator('.catalog').evaluate(el => el.scrollWidth)).toBe(width)
      await expect(page.getByRole('button', { name: /^Invite/ })).toHaveCSS('height', '44px')
      const nav = page.getByRole('navigation', { name: 'Administration' })
      await expect(nav).toHaveCSS('height', '48px')
      await expect.poll(() => nav.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    }
    const row = page.getByRole('button', { name: /Alex Morgan.*Administrator/ })
    await expect(row.locator('.admin-avatar')).toHaveCSS('background-color', 'rgb(68, 60, 54)')
    await expect(row.locator('.admin-avatar')).toHaveCSS('color', 'rgb(241, 177, 141)')
    await row.click()
    const dialog = await expectDrawer(page, 'Alex Morgan')
    await expect(dialog).toHaveCSS('border-radius', '14px 14px 0px 0px')
    await expect(dialog).toContainText('last active administrator')
    await expect(dialog.getByRole('button', { name: /Disable access/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(row).toBeFocused()
    await page.getByRole('link', { name: /All artifacts/ }).click()
    await expect(page).toHaveURL(origin + '/')
    await expect(page.getByRole('button', { name: /Color theme · Dark/ })).toBeVisible()
  })
})

test('hides administration from users without management access, including on direct navigation', async ({ page, request }) => {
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
    await expect(page.getByRole('button', { name: 'Clear search', exact: true })).toHaveCSS('height', '44px')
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
    const item = { id: 'new', email, provider: 'other', expires_at: Math.floor(Date.now() / 1000) + 604800, revoked_at: null, used_at: null, organization_id: null, organization_name: null, review_invitation: false }
    await page.route('**/api/administration/invitations', route => {
      expect(route.request().postDataJSON()).toEqual({ email, provider: 'other', organization_id: null })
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

const studio = { id: 'studio', name: 'Design Studio', role: 'owner', can_invite: true } as const
const external = { id: 'other', name: 'Other team', role: 'member', can_invite: false } as const

async function openOrg(page: Page) {
  await page.getByRole('button', { name: /^Organizations/ }).click()
  await page.getByRole('button', { name: /Design Studio/ }).click()
}

test('shows account memberships and keeps organization invitation scope separate from sign-in', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin)
    data.organizations.push(studio, external)
    data.memberships.push(
      { user_id: '0', organization_id: 'studio', role: 'owner', source: 'manual', source_domain: null },
      { user_id: '0', organization_id: 'other', role: 'member', source: 'invitation', source_domain: null },
    )
    data.default_organization_id = 'other'
    const email = 'invited@example.org'
    await page.route('**/api/administration/invitations', route => {
      expect(route.request().postDataJSON()).toEqual({ email, provider: 'google', organization_id: 'studio' })
      data.invitations.push({ id: 'new', email, provider: 'google', expires_at: Date.now() / 1000 + 86400,
        revoked_at: null, used_at: null, organization_id: 'studio', organization_name: studio.name, review_invitation: false })
      return route.fulfill({ json: { url: '/auth/invite/new' } })
    })
    await page.goto(origin + '/administration')
    await expect(page.getByRole('button', { name: /Beatriz Lima.*User.*Workspace.*Instance only/ })).toBeVisible()
    await page.getByRole('button', { name: /Alex Morgan.*Design Studio.*Other team/ }).click()
    const details = await expectDrawer(page, 'Alex Morgan')
    await expect(details).toContainText('Owner · Manual')
    await expect(details).toContainText('Member · Invitation')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /^Invite/ }).click()
    const invite = await expectDrawer(page, 'Invite someone')
    await expect(invite.getByLabel('Organization')).toHaveValue('')
    await expect(invite.getByText('Other team')).toHaveCount(0)
    await page.keyboard.press('Escape')
    data.default_organization_id = 'studio'
    await page.reload()
    await page.getByRole('button', { name: /^Invite/ }).click()
    await expect(invite.getByLabel('Organization')).toHaveValue('studio')
    await invite.getByLabel('Organization').selectOption('')
    await expect(invite).toContainText('sign-in only')
    await invite.getByLabel('Organization').selectOption('studio')
    await invite.getByLabel('Email address').fill(email)
    await invite.getByRole('button', { name: 'Create invitation' }).click()
    const ready = await expectDrawer(page, 'Invitation ready')
    await expect(ready).toContainText('Design Studio')
    await ready.getByRole('button', { name: 'Done' }).click()
    await page.getByRole('button', { name: /^Invitations/ }).click()
    await page.getByRole('button', { name: /invited@example.org.*Design Studio/ }).click()
    await expect(await expectDrawer(page, 'Invitation')).toContainText('Design Studio')
  })
})

test('identifies ambiguous organizations from the directory through invitation revocation', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin)
    const other = { ...studio, id: 'other' }
    const reserved = { ...studio, id: 'reserved', name: 'Instance only' }
    data.organizations.push(studio, other, reserved)
    data.default_organization_id = studio.id
    data.memberships.push({ user_id: '0', organization_id: 'other', role: 'owner', source: 'manual', source_domain: null })
    const owner = { ...data.people[0]!, role: 'owner', source: 'manual', source_domain: null }
    await page.route('**/api/organizations/other/members', route => route.fulfill({ json: {
      role: 'owner', people: [owner], workspace_domain: null, google_workspace: false,
    } }))
    const email = 'new@example.org'
    await page.route('**/api/administration/invitations', route => {
      expect(route.request().postDataJSON()).toEqual({ email, provider: 'google', organization_id: other.id })
      data.invitations.push({ id: 'new', email, provider: 'google', expires_at: Date.now() / 1000 + 86400,
        revoked_at: null, used_at: null, organization_id: other.id, organization_name: other.name, review_invitation: false })
      return route.fulfill({ json: { url: '/auth/invite/new' } })
    })
    await page.goto(origin + '/administration')
    await expect(page.getByRole('button', { name: /Alex Morgan.*Design Studio \(other\)/ })).toBeVisible()
    await page.getByRole('button', { name: /^Organizations/ }).click()
    await expect(page.getByRole('button', { name: /Design Studio \(studio\)/ })).toBeVisible()
    await page.getByRole('button', { name: /Design Studio \(other\)/ }).click()
    await expect(page.getByRole('heading', { name: 'Design Studio (other)' })).toBeVisible()
    await page.getByRole('button', { name: 'Set as default' }).click()
    await expect(await expectDrawer(page, 'Set as default?')).toContainText('Design Studio (other)')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: /^Invite/ })).toHaveCount(1)
    await page.getByRole('button', { name: 'Invite', exact: true }).click()
    const invite = await expectDrawer(page, 'Invite someone')
    const selector = invite.getByLabel('Organization')
    await expect(selector).toHaveValue(other.id)
    await expect(selector.locator('option')).toHaveText([
      'Instance only', 'Organization · Design Studio (studio)', 'Organization · Design Studio (other)', 'Organization · Instance only (reserved)',
    ])
    await selector.selectOption(reserved.id)
    await expect(invite).toContainText('joins Organization · Instance only (reserved)')
    await selector.selectOption(other.id)
    await invite.getByLabel('Email address').fill(email)
    await invite.getByRole('button', { name: 'Create invitation' }).click()
    const ready = await expectDrawer(page, 'Invitation ready')
    await expect(ready).toContainText('Design Studio (other)')
    await ready.getByRole('button', { name: 'Done' }).click()
    await page.getByRole('button', { name: /^Invitations/ }).click()
    await page.getByRole('button', { name: /new@example.org.*Design Studio \(other\)/ }).click()
    await expect(await expectDrawer(page, 'Invitation')).toContainText('Design Studio (other)')
    await page.getByRole('button', { name: /Revoke invitation/ }).click()
    await expect(await expectDrawer(page, 'Revoke invitation?')).toContainText('Design Studio (other)')
  })
})

test('refreshes the roster after a stale Make manual member request', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin)
    data.organizations.push(studio)
    const expected = { role: 'member', source: 'workspace', source_domain: 'example.org' }
    let changed = false
    await page.route('**/api/organizations/studio/members', route => route.fulfill({ json: {
      role: 'owner', workspace_domain: 'example.org', google_workspace: true,
      people: [
        { ...data.people[0]!, role: 'owner', source: 'manual', source_domain: null },
        { ...data.people[1]!, ...(changed ? { role: 'admin', source: 'manual', source_domain: null } : expected) },
      ],
    } }))
    await page.route('**/api/organizations/studio/members/1', route => {
      expect(route.request().postDataJSON()).toEqual({ role: 'member', expected })
      changed = true
      return route.fulfill({ status: 409 })
    })
    await page.goto(origin + '/administration')
    await openOrg(page)
    const edit = page.getByRole('button', { name: /Edit membership for Beatriz/ })
    await edit.click()
    await page.getByRole('button', { name: 'Make manual member' }).click()
    await expect(page.getByRole('alert')).toContainText('Access has changed')
    await edit.click()
    await expect(page.getByLabel('Organization role')).toHaveValue('admin')
    await expect(page.getByRole('button', { name: 'Make manual member' })).toHaveCount(0)
  })
})

test('creates an organization, sets and clears the default and changes membership without editing account roles', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin)
    const owner = { ...data.people[0]!, role: 'owner', source: 'manual', source_domain: null }
    const second = { ...data.people[1]!, role: 'member', source: 'manual', source_domain: null }
    const people = [owner]
    await page.route('**/api/organizations', route => {
      expect(route.request().postDataJSON()).toEqual({ name: studio.name, owner_id: '0', require_new_name: true })
      data.organizations.push(studio)
      data.memberships.push({ user_id: '0', organization_id: 'studio', role: 'owner', source: 'manual', source_domain: null })
      return route.fulfill({ json: { id: studio.id } })
    })
    await page.route('**/api/administration/default-organization', route => {
      data.default_organization_id = route.request().postDataJSON().organization_id
      return route.fulfill({ status: 204 })
    })
    await page.route('**/api/organizations/studio/members', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: {
        role: 'owner', people, workspace_domain: null, google_workspace: false,
      } })
      expect(route.request().postDataJSON()).toEqual({ user_ids: ['1'] })
      second.role = 'member'
      people.push(second)
      return route.fulfill({ status: 204 })
    })
    await page.route('**/api/organizations/studio/members/1', route => {
      const { role, expected } = route.request().postDataJSON()
      expect(expected).toEqual({ role: second.role, source: second.source, source_domain: second.source_domain })
      if (role === null) people.pop()
      else second.role = role
      return route.fulfill({ status: 204 })
    })
    await page.goto(origin + '/administration')
    await page.getByRole('button', { name: /^Organizations/ }).click()
    await page.getByRole('button', { name: 'Create organization' }).click()
    const create = await expectDrawer(page, 'Create organization')
    await create.getByLabel('Organization name').fill(studio.name)
    await create.getByRole('button', { name: 'Create organization' }).click()
    await expect(page.getByText(/Configure Google sign-in/)).toBeVisible()
    await expect(page.getByRole('button', { name: /Edit membership for Alex/ })).toHaveCount(0)
    for (const label of ['Set as default', 'Clear default']) {
      await page.getByRole('button', { name: label }).click()
      const dialog = await expectDrawer(page, label + '?')
      await dialog.getByRole('button', { name: label }).click()
      await expect(dialog).toHaveCount(0)
      expect(data.default_organization_id).toBe(label === 'Set as default' ? 'studio' : null)
    }
    async function add() {
      await page.getByRole('button', { name: 'Add accounts' }).click()
      const dialog = await expectDrawer(page, 'Add accounts')
      await expect(dialog.getByText('Daniel Park')).toHaveCount(0)
      await dialog.getByRole('checkbox', { name: /Beatriz/ }).check()
      await dialog.getByRole('button', { name: 'Add selected' }).click()
      await expect(dialog).toHaveCount(0)
    }
    await add()
    const edit = page.getByRole('button', { name: /Edit membership for Beatriz/ })
    await edit.click()
    await page.getByLabel('Organization role').selectOption('admin')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Administrator', { exact: false }).first()).toBeVisible()
    await edit.click()
    await page.getByRole('button', { name: /Remove from organization/ }).click()
    const remove = await expectDrawer(page, 'Remove member?')
    await expect(remove).toContainText('Direct grants remain')
    await remove.getByRole('button', { name: 'Remove member' }).click()
    await expect(page.getByRole('heading', { name: 'Members 1' })).toBeVisible()
    await add()
    await expect(edit).toBeVisible()
    expect(second.role).toBe('member')
    expect(data.people[1]?.admin).toBe(false)
  })
})

test('gives organization administrators exact email lookup and batch addition without the instance directory', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin, false)
    let directoryRequests = 0
    await page.route('**/api/administration', route => {
      directoryRequests++
      return route.fulfill({ status: 403 })
    })
    await page.route('**/api/organizations', route => route.fulfill({ json: {
      organizations: [{ ...studio, role: 'admin' }, external],
    } }))
    const people = [ { ...data.people[0]!, role: 'admin', source: 'manual', source_domain: null },
      { ...data.people[1]!, role: 'owner', source: 'manual', source_domain: null } ]
    const matches = ['first', 'second'].map(id => ({
      ...data.people[1]!, id, issuer: id + '.example.org', name: 'Sam', email: 'same@example.org',
    }))
    let queries = 0
    await page.route('**/api/organizations/studio/lookup', route => {
      expect(route.request().postDataJSON()).toEqual({ email: 'same@example.org' })
      expect(route.request().headers()['x-scena-csrf']).toBe('test-token')
      queries++
      return route.fulfill({ json: { people: matches } })
    })
    await page.route('**/api/organizations/studio/members', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: {
        role: 'admin', workspace_domain: null, google_workspace: true, people,
      } })
      expect(route.request().postDataJSON()).toEqual({ user_ids: ['second', 'first'] })
      people.push(...matches.map(person => ({ ...person, role: 'member', source: 'manual', source_domain: null })))
      return route.fulfill({ status: 204 })
    })
    await page.goto(origin)
    await page.getByRole('button', { name: /Account ·/ }).click()
    await page.getByRole('menuitem', { name: 'Administration' }).click()
    await expect(page.getByRole('button', { name: /Design Studio/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /Other team|^People|^Invite|Create organization|Sign-in & access/ })).toHaveCount(0)
    await page.getByRole('button', { name: /Design Studio/ }).click()
    await page.setViewportSize({ width: 320, height: 690 })
    await page.getByRole('button', { name: 'Add accounts' }).click()
    const dialog = await expectDrawer(page, 'Add accounts')
    const email = dialog.getByLabel('Exact verified email')
    await email.fill('sam')
    await dialog.getByRole('button', { name: 'Look up' }).click()
    expect(queries).toBe(0)
    await email.fill('same@example.org')
    await dialog.getByRole('button', { name: 'Look up' }).click()
    await dialog.getByRole('checkbox', { name: /second.example.org/ }).check()
    await dialog.getByRole('checkbox', { name: /first.example.org/ }).check()
    await dialog.getByRole('button', { name: 'Add selected' }).click()
    await expect(page.getByRole('heading', { name: 'Members 4' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Edit membership for Sam · second' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Configure rule|Edit membership for Beatriz|Set as default/ })).toHaveCount(0)
    await expect.poll(() => page.locator('.catalog').evaluate(el => el.scrollWidth)).toBe(320)
    expect(queries).toBe(1)
    expect(directoryRequests).toBe(0)
  })
})

test('warns before Workspace joins, retains members after disabling and checks selected removals for conflicts', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const data = await setup(page, origin)
    data.organizations.push(studio)
    data.memberships.push({ user_id: '0', organization_id: 'studio', role: 'owner', source: 'manual', source_domain: null })
    const owner = { ...data.people[0]!, role: 'owner', source: 'manual', source_domain: null }
    const automatic = ['1', '2', '3'].map(id => ({ ...data.people[1]!, id, name: 'Automatic ' + id,
      role: 'member', source: 'workspace', source_domain: 'example.org' }))
    let domain: string | null = null
    let retained = automatic
    let attempts = 0
    await page.route('**/api/organizations/studio/members', route => route.fulfill({ json: {
      role: 'owner', workspace_domain: domain, google_workspace: true, people: [owner, ...retained],
    } }))
    await page.route('**/api/organizations/studio/workspace', route => {
      domain = route.request().postDataJSON().domain
      return route.fulfill({ status: 204 })
    })
    await page.route('**/api/organizations/studio/workspace/removals', route => {
      expect(route.request().postDataJSON()).toEqual({ members: [
        { user_id: '2', source_domain: 'example.org' }, { user_id: '3', source_domain: 'example.org' },
      ] })
      attempts++
      if (attempts === 1) return route.fulfill({ status: 409 })
      retained = automatic.slice(0, 1)
      return route.fulfill({ status: 204 })
    })
    await page.goto(origin + '/administration')
    await openOrg(page)
    const configure = page.getByRole('button', { name: 'Configure rule' })
    for (const width of [1440, 1024, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await expect(configure).toBeVisible()
      await expect.poll(() => page.locator('.catalog').evaluate(el => el.scrollWidth)).toBe(width)
    }
    await configure.click()
    const rule = await expectDrawer(page, 'Automatic membership')
    await rule.getByLabel('Google Workspace rule').selectOption('on')
    await expect(rule.getByRole('alert')).toContainText('reviews and canvases shared with Design Studio')
    await expect(rule).toContainText('--organization')
    await rule.getByLabel('Verified Workspace domain').fill('https://example.org')
    await rule.getByRole('button', { name: 'Save rule' }).click()
    await expect(rule.getByText(/Enter a domain/)).toBeVisible()
    expect(domain).toBeNull()
    await rule.getByLabel('Verified Workspace domain').fill('Example.org')
    await rule.getByRole('button', { name: 'Save rule' }).click()
    await expect(page.getByText(/People join on sign-in/)).toBeVisible()
    expect(domain).toBe('example.org')
    await configure.click()
    await rule.getByLabel('Verified Workspace domain').fill('new.example.org')
    await expect(rule).toContainText('Existing members keep access')
    await expect(rule).toContainText('Automatic 1')
    await rule.getByRole('button', { name: 'Save rule' }).click()
    await expect(page.getByText(/3 members from previous rules/)).toBeVisible()
    expect(domain).toBe('new.example.org')
    await configure.click()
    await rule.getByLabel('Google Workspace rule').selectOption('off')
    await rule.getByRole('button', { name: 'Save rule' }).click()
    await expect(page.getByText(/3 members from previous rules/)).toBeVisible()
    expect(domain).toBeNull()
    expect(attempts).toBe(0)
    for (const attempt of [1, 2]) {
      await page.getByRole('button', { name: 'Review automatic members' }).click()
      const cleanup = await expectDrawer(page, 'Automatic members')
      await expect(cleanup.getByRole('checkbox')).toHaveCount(3)
      await cleanup.getByRole('checkbox', { name: /Automatic 2/ }).check()
      await cleanup.getByRole('checkbox', { name: /Automatic 3/ }).check()
      await cleanup.getByRole('button', { name: 'Remove selected' }).click()
      const confirmation = await expectDrawer(page, 'Remove 2 members?')
      await expect(confirmation).not.toContainText('Automatic 1')
      await confirmation.getByRole('button', { name: 'Confirm removal' }).click()
      await expect(confirmation).toHaveCount(0)
      if (attempt === 1) await expect(page.getByRole('alert')).toContainText('Access has changed')
    }
    await expect(page.getByRole('heading', { name: 'Members 2' })).toBeVisible()
    await expect(page.getByText('Automatic 1')).toBeVisible()
    await expect(page.getByText('Automatic 2')).toHaveCount(0)
  })
})
