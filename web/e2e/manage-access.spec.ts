import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { AccessOverview } from '../src/access/hosted-api'
import { withBoard } from './canvas-fixture'

const owner = { id: 'owner', name: 'Morgan Smith', email: 'morgan@example.org', instance_admin: true }
const peer = { id: 'alex', name: 'Alex Brown', email: 'alex@example.org' }
const guest = { id: 'lee', name: 'Lee Stewart', email: 'lee@example.org' }

async function openAccess(page: Page, request: APIRequestContext, origin: string, overview: AccessOverview, comment = false) {
  await page.context().grantPermissions(['local-network-access'], { origin })
  const published = await request.post(origin + '/api/publish', {
    data: { title: 'Checkout redesign', html: '<!doctype html><title>Checkout</title><p>Hello</p>' },
  })
  const { review_id } = await published.json()
  const url = origin + '/reviews/' + review_id
  const api = origin + '/api/reviews/' + review_id
  const snapshot = await (await request.get(api)).json()
  const preview = new URL(snapshot.preview)
  preview.searchParams.set('ticket', 'a'.repeat(64))
  await page.route(url, async route => {
    const response = await route.fetch()
    await route.fulfill({ response, body: (await response.text()).replace('content="hosted"', 'content="authenticated"') })
  })
  await page.route(origin + '/api/auth/session', route => route.fulfill({ json: {
    authenticated: true, csrf_token: 'csrf', user: owner,
    providers: [{ id: 'oidc', label: 'Example', login_url: '/login' }],
  } }))
  await page.route(api, route => route.fulfill({ json: {
    ...snapshot, preview: preview.href, role: 'viewer', capabilities: { comment, edit: false, manage_access: true },
  } }))
  await page.route(api + '/preview-ticket', route => route.fulfill({ json: { url: preview.href } }))
  await page.route(api + '/access', route => route.fulfill({ json: overview }))
  await page.goto(url)
  await page.getByRole('button', { name: 'Expand review controls' }).click()
  const share = page.getByRole('button', { name: 'Share', exact: true })
  await expect(share).toBeInViewport({ ratio: 1 })
  await share.click()
  const dialog = page.getByRole('dialog', { name: 'Share', exact: true })
  await expect(dialog.getByRole('heading', { name: 'Direct access' })).toBeVisible()
  return { dialog, api, review_id }
}

function access(): AccessOverview {
  return {
    organization_id: 'org-1', organization_name: 'Design Lab', audience: 'organization', organization_role: 'commenter',
    people: [
      { ...owner, role: 'viewer', manage_access: true },
      { ...peer, role: 'editor', manage_access: true, inherited_role: 'commenter' },
    ],
    requests: [{ id: 'pending', person: guest, invited_role: 'viewer', message: 'Can I review the copy?' }],
    invitations: [], publication: null, can_publish_publicly: true,
  }
}

test('a manager edits direct access, preserves independent permissions and confirms what remains', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const overview = access()
    const { dialog, api } = await openAccess(page, request, origin, overview)
    const writes: unknown[] = []
    await page.route(api + '/access/grants/alex', route => {
      const data = route.request().postDataJSON()
      writes.push(data)
      Object.assign(overview.people[1]!, data)
      return route.fulfill({ status: 204 })
    })
    const heading = dialog.getByRole('heading', { name: 'Share', exact: true })
    await expect(heading).toHaveCSS('font-family', /Fraunces/)
    await expect(heading).toHaveCSS('font-size', '26.4px')
    await expect(heading).toHaveCSS('font-weight', '550')
    await expect(dialog.getByRole('button', { name: 'Approve request from Lee Stewart' })).toHaveCSS('border-radius', '9px')
    await expect(dialog).toContainText('Design Lab members can comment on this review.')
    await expect(dialog.getByRole('button', { name: 'Direct access for Morgan Smith' })).toHaveText('Viewer')
    const role = dialog.getByRole('button', { name: 'Direct access for Alex Brown' })
    const menu = dialog.getByRole('menu', { name: 'Direct access for Alex Brown' })
    await expect(role).toHaveCSS('min-height', '32px')
    await role.click()
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitemradio', { name: 'Editor' })).toHaveCSS('min-height', '32px')
    await expect(menu.getByRole('menuitemradio', { name: 'Editor' })).toBeChecked()
    await expect(menu.getByRole('menuitemcheckbox', { name: 'Manage access' })).toBeChecked()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(role).toBeFocused()
    await role.click()
    await menu.getByRole('menuitemradio', { name: 'Viewer' }).click()
    await expect(role).toHaveText('Viewer')
    await expect(role).toBeFocused()
    expect(writes).toEqual([{ role: 'viewer', manage_access: true }])
    await expect(dialog).toContainText('Effective access · Commenter through Design Lab')
    await role.click()
    await menu.getByRole('menuitemcheckbox', { name: 'Manage access' }).click()
    await expect.poll(() => writes[1]).toEqual({ role: 'viewer', manage_access: false })
    await role.click()
    await menu.getByRole('menuitem', { name: 'Remove direct access' }).click()
    const confirmation = dialog.getByRole('group', { name: 'Remove direct access' })
    await expect(confirmation).toContainText('keep Commenter access through Design Lab')
    await confirmation.getByRole('button', { name: 'Cancel' }).click()
    expect(writes).toHaveLength(2)
    await role.click()
    await menu.getByRole('menuitem', { name: 'Remove direct access' }).click()
    await confirmation.getByRole('button', { name: 'Remove direct access' }).click()
    await expect(dialog).toContainText('Alex Brown keeps Commenter access through Design Lab.')
    expect(writes[2]).toEqual({ role: null, manage_access: false })
    await dialog.getByText('Inherited access (1)').click()
    await expect(role).toHaveText('Grant access')
  })
})

test('request roles stay local until approval and decline does not grant access', async ({ page, request }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await withBoard(request, async origin => {
    const overview = access()
    overview.people[1]!.inherited_role = null
    overview.people[1]!.canvas_sources = [{ role: 'commenter', title: 'Launch plan' }, { role: 'viewer' }]
    overview.requests.push({ id: 'another', person: { id: 'other', name: 'Robin', email: null } })
    const { dialog, api } = await openAccess(page, request, origin, overview)
    const decisions: unknown[] = []
    await page.route(api + '/access/requests/*', route => {
      const data = route.request().postDataJSON()
      const id = route.request().url().split('/').pop()
      const pending = overview.requests.find(item => item.id === id)!
      decisions.push({ id, ...data })
      overview.requests = overview.requests.filter(item => item !== pending)
      if (data.decision === 'approve') overview.people.push({ ...pending.person, role: data.role, manage_access: false })
      return route.fulfill({ status: 204 })
    })
    await dialog.getByRole('button', { name: 'Direct access for Alex Brown' }).click()
    await dialog.getByRole('menu', { name: 'Direct access for Alex Brown' })
      .getByRole('menuitem', { name: 'Remove direct access' }).click()
    await expect(dialog).toContainText('keep Commenter access through the canvas “Launch plan”')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    const role = dialog.getByRole('button', { name: 'Role on approval for Lee Stewart' })
    await expect(role).toHaveText('Viewer')
    await role.click()
    await dialog.getByRole('menu', { name: 'Role on approval for Lee Stewart' })
      .getByRole('menuitemradio', { name: 'Editor' }).click()
    await expect(role).toHaveText('Editor')
    await expect(dialog).toContainText('Approve to grant Editor access.')
    expect(decisions).toEqual([])
    const row = dialog.getByRole('listitem').filter({ hasText: 'Lee Stewart' })
    await expect(row).toContainText('Can I review the copy?')
    await row.getByRole('button', { name: 'Approve' }).click()
    await expect(dialog.getByRole('button', { name: 'Direct access for Lee Stewart' })).toHaveText('Editor')
    await dialog.getByRole('button', { name: 'Decline' }).click()
    await expect(dialog).toContainText('No pending requests.')
    await expect(dialog.getByRole('button', { name: 'Add people' })).toBeFocused()
    await expect(dialog.getByText('Robin')).toHaveCount(0)
    expect(decisions).toEqual([
      { id: 'pending', decision: 'approve', role: 'editor' },
      { id: 'another', decision: 'decline', role: 'commenter' },
    ])
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  })
})

test('sharing names the organization and keeps admission separate from review invitations', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const overview = access()
    const { dialog, api, review_id } = await openAccess(page, request, origin, overview)
    await page.route(api + '/access/audience', route => {
      Object.assign(overview, route.request().postDataJSON())
      return route.fulfill({ status: 204 })
    })
    await dialog.getByRole('button', { name: 'Change review audience' }).click()
    const audience = dialog.getByRole('menu', { name: 'Change review audience' })
    await expect(audience).toContainText('org-1')
    await expect(audience.getByRole('menuitemradio', { name: 'Design Lab · Commenter' })).toBeChecked()
    await expect(audience.getByRole('menuitemradio', { name: /Editor/ })).toHaveCount(0)
    await audience.getByRole('menuitemradio', { name: 'Restricted' }).click()
    await expect(audience).toBeHidden()
    await expect(dialog.getByText('Restricted', { exact: true })).toBeVisible()
    expect(overview.audience).toBe('specific')
    await page.route(api + '/access/people?*', route => route.fulfill({ json: { people: [guest] } }))
    const invitations: unknown[] = []
    await page.route(origin + '/api/administration/reviews/' + review_id + '/invitations', route => {
      invitations.push(route.request().postDataJSON())
      return route.fulfill({ json: { url: origin + '/auth/invite/invite-link' } })
    })
    await dialog.getByRole('button', { name: 'Add people' }).click()
    const add = page.getByRole('dialog', { name: 'Add people' })
    await expect(add.getByText('No more people are available in the directory.')).toBeVisible()
    const mode = add.getByRole('combobox', { name: 'Grant access through' })
    for (const field of [mode, add.getByLabel('Role for selected people'), add.getByRole('searchbox')]) {
      await expect(field).toHaveCSS('font-family', /Instrument Sans/)
      await expect(field).toHaveCSS('font-size', '14px')
      await expect(field).toHaveCSS('height', '44px')
    }
    await mode.selectOption('invite')
    await expect(add).toContainText('A review manager must then approve the request.')
    await add.getByLabel('Email', { exact: true }).fill('new@example.org')
    await mode.selectOption('both')
    await expect(add).toContainText('It grants no organization membership.')
    await expect(add).toContainText('Google Workspace rules can still add the recipient to an organization.')
    await expect(add.getByLabel('Sign-in provider')).toHaveValue('oidc')
    await add.getByRole('button', { name: 'Create invitation' }).click()
    await expect(dialog.getByLabel('Invitation link')).toHaveValue(origin + '/auth/invite/invite-link')
    expect(invitations).toEqual([{ email: 'new@example.org', provider: 'oidc', role: 'viewer' }])
    await expect(dialog.getByRole('heading', { name: 'Public link' })).toBeVisible()
  })
})

test('account invitations and public links stay scoped to the review', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const overview = access()
    const { dialog, api, review_id } = await openAccess(page, request, origin, overview)
    const invitation = origin + '/reviews/' + review_id + '?invite=account'
    await page.route(api + '/access/invitations', route => {
      expect(route.request().postDataJSON()).toEqual({ user_id: peer.id, email: peer.email, role: 'commenter' })
      return route.fulfill({ json: { url: invitation } })
    })
    await dialog.getByRole('button', { name: 'Direct access for Alex Brown' }).click()
    await dialog.getByRole('menu', { name: 'Direct access for Alex Brown' })
      .getByRole('menuitem', { name: 'Create invitation' }).click()
    const add = page.getByRole('dialog', { name: 'Add people' })
    await expect(add.getByText(peer.email)).toBeVisible()
    await expect(add.getByRole('combobox', { name: 'Grant access through' })).toHaveCount(0)
    await add.getByLabel('Invitation role').selectOption('commenter')
    await add.getByRole('button', { name: 'Create invitation' }).click()
    await expect(dialog.getByLabel('Invitation link')).toHaveValue(invitation)
    await page.route(api + '/access/publication', route => {
      const req = route.request()
      overview.publication = req.method() === 'DELETE' ? null : { ...req.postDataJSON(), url: origin + '/public/revision' }
      return route.fulfill({ status: 204 })
    })
    await dialog.getByRole('button', { name: 'Publish current revision' }).click()
    expect(overview.publication).toBeNull()
    await dialog.getByRole('button', { name: 'Publish revision' }).click()
    await expect(dialog.getByRole('button', { name: 'Copy public link' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Withdraw' }).click()
    await dialog.getByRole('button', { name: 'Withdraw public link' }).click()
    await expect(dialog).toContainText('Public link withdrawn.')
    expect(overview.publication).toBeNull()
  })
})

test('account IDs distinguish identical people in grants, requests and the directory', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const overview = access()
    overview.requests = [
      { id: 'r1', person: { ...peer, id: 'first' } },
      { id: 'r2', person: { ...peer, id: 'second' } },
    ]
    const { dialog, api } = await openAccess(page, request, origin, overview)
    for (const id of ['alex', 'first', 'second']) {
      await expect(dialog.getByText('Account ID · ' + id, { exact: true })).toBeVisible()
    }
    await expect(dialog.getByText('Account ID · owner')).toHaveCount(0)
    const direct = 'Direct access for Alex Brown · alex'
    await dialog.getByRole('button', { name: direct }).click()
    await dialog.getByRole('menu', { name: direct }).getByRole('menuitem', { name: 'Remove direct access' }).click()
    await expect(dialog.getByRole('group', { name: 'Remove direct access' })).toContainText('Alex Brown · alex')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await page.route(api + '/access/requests/r2', route => {
      expect(route.request().postDataJSON()).toEqual({ role: 'commenter', decision: 'approve' })
      overview.requests.pop()
      overview.people.push({ ...peer, id: 'second', role: 'commenter', manage_access: false })
      return route.fulfill({ status: 204 })
    })
    await dialog.getByRole('button', { name: 'Approve request from Alex Brown · second' }).click()
    await expect(dialog.getByRole('button', { name: 'Direct access for Alex Brown · second' })).toHaveText('Commenter')
    await expect(dialog.getByRole('button', { name: 'Role on approval for Alex Brown · first' })).toBeVisible()
    await page.route(api + '/access/people?*', route => route.fulfill({
      json: { people: [peer, { ...peer, id: 'third' }, { ...peer, id: 'fourth' }] },
    }))
    await page.route(api + '/access/grants', route => {
      expect(route.request().postDataJSON()).toEqual({ people: ['fourth'], role: 'viewer', manage_access: false })
      overview.people.push({ ...peer, id: 'fourth', role: 'viewer', manage_access: false })
      return route.fulfill({ status: 204 })
    })
    await dialog.getByRole('button', { name: 'Add people' }).click()
    const add = page.getByRole('dialog', { name: 'Add people' })
    await add.getByRole('checkbox', { name: /Account ID · fourth/ }).check()
    await expect(add.getByRole('checkbox', { name: /Account ID · third/ })).not.toBeChecked()
    await add.getByRole('button', { name: 'Grant access' }).click()
    await expect(dialog.getByRole('button', { name: 'Direct access for Alex Brown · fourth' })).toHaveText('Viewer')
  })
})

test.describe('touch controls', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('shows the invitation role and description above the footer on tablets', async ({ page, request }) => {
    await page.setViewportSize({ width: 1024, height: 1366 })
    await withBoard(request, async origin => {
      const { dialog, api } = await openAccess(page, request, origin, access())
      await page.route(api + '/access/people?*', route => route.fulfill({ json: { people: [] } }))
      await dialog.getByRole('button', { name: 'Add people' }).tap()
      const add = page.getByRole('dialog', { name: 'Add people' })
      await add.getByLabel('Grant access through').selectOption('both')
      const description = add.getByText('Open the review and read its threads.')
      await expect(description).toBeInViewport({ ratio: 1 })
      await expect(add.getByLabel('Invitation role')).toBeInViewport({ ratio: 1 })

      await page.setViewportSize({ width: 390, height: 568 })
      await description.scrollIntoViewIfNeeded()
      await expect(description).toBeInViewport({ ratio: 1 })
      await expect(add.getByRole('button', { name: 'Create invitation' })).toBeInViewport({ ratio: 1 })
    })
  })

  test('keeps role actions and menu rows large enough to tap', async ({ page, request }) => {
    await withBoard(request, async origin => {
      const { dialog } = await openAccess(page, request, origin, access())
      const role = dialog.getByRole('button', { name: 'Direct access for Alex Brown' })
      await expect(role).toHaveCSS('min-height', '44px')
      await role.tap()
      await expect(dialog.getByRole('menuitemradio', { name: 'Editor' })).toHaveCSS('min-height', '44px')
    })
  })
})

test('Share returns focus to its toolbar button and disappears without permission', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const { dialog, api } = await openAccess(page, request, origin, access())
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    const share = page.getByRole('button', { name: 'Share', exact: true })
    await expect(share).toBeFocused()
    await share.press('Enter')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Close access panel' }).click()
    await expect(share).toBeFocused()
    const snapshot = await (await request.get(api)).json()
    await page.route(api, route => route.fulfill({ json: {
      ...snapshot, role: 'viewer', capabilities: { comment: false, edit: false, manage_access: false },
    } }))
    await page.reload()
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await expect(page.getByRole('button', { name: 'Preview options' })).toBeVisible()
    await expect(share).toHaveCount(0)
  })
})

test.describe('narrow review toolbar', () => {
  test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })

  test('a manager can cancel target selection above a wrapped toolbar', async ({ page, request }) => {
    await withBoard(request, async origin => {
      const { dialog } = await openAccess(page, request, origin, access(), true)
      await dialog.getByRole('button', { name: 'Close access panel' }).tap()
      await page.getByRole('button', { name: 'Select element', exact: true }).tap()
      await page.frameLocator('iframe').locator('p').tap()
      const change = page.getByRole('button', { name: 'Change target' })
      await change.tap()
      const cancel = page.getByRole('button', { name: 'Cancel change' })
      await expect(cancel).toBeVisible()
      await expect.poll(() => cancel.evaluate(button => {
        const box = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })).toBe(true)
      await cancel.tap()
      await expect(change).toBeVisible()
    })
  })
})
