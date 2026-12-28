import { scenaEnv } from './environment'
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const binary = fileURLToPath(new URL('../../target/debug/scena', import.meta.url))
const fixture = readFileSync(new URL('../../tests/fixtures/proposal.html', import.meta.url), 'utf8')

async function ready(page: Page) {
  await expect(page.getByRole('status', { includeHidden: true }).filter({ hasText: /^Ready$/ })).toBeAttached()
  const skip = page.getByRole('button', { name: 'Skip', exact: true })
  if (await skip.isVisible()) await skip.click()
  await page.getByRole('button', { name: 'Expand review controls' }).click()
}

test('Home and review share notification history, banners, settings and mute state', async ({ page }) => {
  test.setTimeout(90_000)
  const run = mkdtempSync(join(tmpdir(), 'scena-notifications-'))
  const profile = join(run, 'profile')
  const env = { ...scenaEnv, SCENA_PROFILE: profile, SCENA_CONFIG: join(run, 'config.json'), SCENA_NO_BROWSER: '1' }
  const cli = (...args: string[]) => execFileSync(binary, args, { env, encoding: 'utf8', timeout: 20_000 })
  const launch = (...args: string[]) => cli(...args).split('\n').find(line => line.startsWith('file://'))!
  const bell = () => page.getByRole('button', { name: /^Notifications, / })
  const center = () => page.getByRole('dialog', { name: 'Notifications', exact: true })
  const banner = () => page.getByRole('region', { name: 'New notifications' })
  try {
    cli('default', 'set', '--local')
    const first = join(run, 'first.html')
    const second = join(run, 'second.html')
    writeFileSync(first, fixture)
    writeFileSync(second, fixture)
    const firstLauncher = launch('open', '--no-browser', first)
    const secondLauncher = launch('open', '--no-browser', second)
    await page.goto(firstLauncher)
    await ready(page)
    await expect(bell()).toHaveAccessibleName('Notifications, 0 unread')
    const firstReview = await page.evaluate(async () => (await (await fetch('/api' + location.pathname)).json()).review as string)
    await page.goto(secondLauncher)
    await ready(page)
    await expect(bell()).toHaveAccessibleName('Notifications, 0 unread')
    const snapshot = await page.evaluate(async () => (await (await fetch('/api' + location.pathname)).json()))
    const secondReview = snapshot.review as string
    const thread = await page.evaluate(async ({ revision, attempt }) => {
      const api = '/api' + location.pathname
      const response = await fetch(api + '/threads', { method: 'POST', headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem(api),
      }, body: JSON.stringify({ revision, attempt, name: 'Owner', body: 'My own comment',
        target: { anchor: 'cutover', label: 'Cutover', quote: '', before: '', after: '', truncated: false } }) })
      if (!response.ok) throw Error('Comment failed')
      return (await response.json()).thread as string
    }, { revision: snapshot.revision, attempt: randomUUID() })
    await page.goto(launch('home', '--no-browser'))
    await expect(bell()).toHaveAccessibleName('Notifications, 0 unread')
    const reference = secondReview + '/' + thread
    cli('threads', 'reply', reference, '--body', 'First reply')
    cli('threads', 'reply', reference, '--body', 'Second reply')
    cli('threads', 'reply', reference, '--body', 'Third reply')
    await expect(banner()).toContainText('3 replies')
    await expect(banner()).toContainText('Third reply')
    await expect(bell()).toHaveAccessibleName('Notifications, 1 unread')
    await banner().getByRole('button', { name: 'Dismiss notification' }).click()
    await bell().click()
    const heading = center().getByRole('heading', { name: 'Notifications' })
    await expect(heading).toHaveCSS('font-family', /Instrument Sans/)
    await expect(heading).toHaveCSS('font-size', '18px')
    await expect(center()).toContainText('3 replies')
    await expect(center()).not.toContainText('My own comment')
    await center().getByRole('button', { name: 'Mark as read', exact: true }).click()
    await expect(bell()).toHaveAccessibleName('Notifications, 0 unread')
    await center().getByRole('button', { name: 'Unread', exact: true }).click()
    await expect(center()).toContainText('All caught up')
    await center().getByRole('button', { name: 'All', exact: true }).click()
    await center().getByRole('button', { name: 'Mark as unread' }).click()
    await expect(bell()).toHaveAccessibleName('Notifications, 1 unread')
    await center().getByRole('button', { name: 'Mark all as read' }).click()
    await expect(bell()).toHaveAccessibleName('Notifications, 0 unread')
    await page.keyboard.press('Escape')
    await expect(bell()).toBeFocused()
    await page.reload()
    await expect(bell()).toHaveAccessibleName('Notifications, 0 unread')
    await expect(banner()).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: /^Color theme/ }).click()
    await page.getByRole('menuitemradio', { name: 'Dark' }).click()
    await bell().click()
    await expect(center()).toBeVisible()
    await expect(heading).toHaveCSS('font-family', /Fraunces/)
    const bounds = await center().boundingBox()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
    await center().getByRole('button', { name: 'Notification settings' }).click()
    const toastSwitch = page.getByRole('switch', { name: 'In-app banners' })
    await expect(toastSwitch).toHaveCSS('border-radius', '9px')
    await expect(toastSwitch).toBeChecked()
    await expect(page.getByRole('switch', { name: 'System notifications' })).not.toBeChecked()
    const settingRequest = page.waitForRequest(request => request.url().endsWith('/api/notifications') &&
      request.postDataJSON()?.action === 'settings')
    await toastSwitch.click()
    expect((await settingRequest).postDataJSON().settings).toEqual({ web_toasts: false })
    await expect(toastSwitch).not.toBeChecked()
    await expect.poll(() => JSON.parse(readFileSync(env.SCENA_CONFIG, 'utf8'))).toEqual({
      default: { destination: 'local' },
      notifications: { web_toasts: false, agent_replies: true, system: false },
    })
    const settings = page.getByRole('dialog', { name: 'Notification settings' })
    await settings.getByText('Local configuration', { exact: true }).click()
    await expect(settings.getByText('~/.config/scena/config.json', { exact: true })).toBeVisible()
    const snippet = settings.locator('pre code')
    expect(JSON.parse((await snippet.textContent())!)).toEqual({
      notifications: { web_toasts: false, agent_replies: true, system: false },
    })
    await page.getByRole('button', { name: 'Close notifications' }).click()
    cli('threads', 'comment', firstReview, '--anchor', 'cutover', '--body', 'Another review')
    await expect(bell()).toHaveAccessibleName('Notifications, 1 unread')
    await expect(banner()).toHaveCount(0)
    await bell().click()
    await center().getByRole('button', { name: /Third reply/ }).click()
    await expect(page).toHaveURL(new RegExp('/reviews/' + secondReview + '\\?thread=' + thread + '$'))
    await expect(page.getByRole('article', { name: 'Conversation' })).toContainText('Third reply')
    const mute = page.getByRole('button', { name: 'Mute this review' })
    await mute.click()
    await expect(page.getByRole('button', { name: 'Unmute this review' })).toBeVisible()
    cli('threads', 'reply', reference, '--body', 'Muted agent reply')
    await expect(page.getByRole('article', { name: 'Conversation' })).toContainText('Muted agent reply')
    await expect(page.locator('#inbox-drawer').getByRole('button', { name: /^Notifications,/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Close inbox' }).click()
    await bell().click()
    await expect(center()).toContainText('Another review')
    await expect(center()).not.toContainText('Muted agent reply')
    const fitsScreen = () => page.locator('.notification-center').evaluate(panel => {
      const rect = panel.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom < document.querySelector('.review-toolbar')!.getBoundingClientRect().top
    })
    await expect.poll(fitsScreen).toBe(true)
    await center().getByRole('button', { name: 'Notification settings' }).click()
    await expect.poll(fitsScreen).toBe(true)
    await page.getByRole('button', { name: 'Back to notifications' }).click()
    await center().getByRole('button', { name: /Another review/ }).click()
    await expect(page).toHaveURL(new RegExp('/reviews/' + firstReview + '\\?thread='))
    await expect(page.getByRole('article', { name: 'Conversation' })).toContainText('Another review')
    await expect(page.locator('#inbox-drawer').getByRole('button', { name: /^Notifications,/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Delete thread' }).click()
    await page.getByRole('button', { name: 'Delete thread', exact: true }).click()
    await expect(page.getByText('No open threads.')).toBeVisible()
    await page.getByRole('button', { name: 'Close inbox' }).click()
    await expect(bell()).toHaveAccessibleName('Notifications, 0 unread')
    await bell().click()
    await expect(center()).not.toContainText('Another review')
    await expect(center()).toContainText('Third reply')
  } finally {
    try { cli('stop') } finally { rmSync(run, { recursive: true, force: true }) }
  }
})
