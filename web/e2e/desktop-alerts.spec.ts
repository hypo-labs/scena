import { test, expect } from '@playwright/test'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'

const binary = fileURLToPath(new URL('../../target/debug/scena', import.meta.url))
const fixture = readFileSync(new URL('../../tests/fixtures/proposal.html', import.meta.url), 'utf8')

async function controls(page: Page) {
  await expect(page.getByRole('status', { includeHidden: true }).filter({ hasText: /^Ready$/ })).toBeAttached()
  const skip = page.getByRole('button', { name: 'Skip', exact: true })
  if (await skip.isVisible()) await skip.click()
  const expand = page.getByRole('button', { name: 'Expand review controls' })
  if (await expand.isVisible()) await expand.click()
  await page.getByRole('button', { name: 'Preview options' }).click()
}

test('desktop alerts group saved messages and reopen the thread with the tab closed', async ({ page, browser }) => {
  test.setTimeout(90_000)
  test.skip(process.platform !== 'linux' && process.platform !== 'darwin')
  test.skip(process.platform === 'linux' && spawnSync('python3', ['-c', 'import dbus, gi']).status !== 0, 'Install python3-dbus and python3-gi for the test notification service')
  const run = mkdtempSync(join(tmpdir(), 'scena-alerts-'))
  const profile = join(run, 'profile')
  const source = join(run, 'proposal.html')
  const alerts = join(run, 'alerts')
  const opened = join(run, 'opened')
  const isLinux = process.platform === 'linux'
  // Real service and OS command boundary, with a deterministic desktop action
  // so this test runs on machines without a notification server or a GUI.
  writeFileSync(join(run, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$1" > "$SCENA_TEST_OPENED"\n`, { mode: 0o700 })
  writeFileSync(join(run, 'terminal-notifier'), `#!/bin/sh\nprintf '%s\\n' 'NOTICE' "$@" >> "$SCENA_TEST_ALERTS"\ncat >> "$SCENA_TEST_ALERTS"\nfor arg do last=$arg; done\nprintf '%s\\n' "$last" > "$SCENA_TEST_OPENED"\n`, { mode: 0o700 })
  const env: NodeJS.ProcessEnv = { ...process.env, SCENA_PROFILE: profile, SCENA_NO_BROWSER: '1',
    SCENA_TEST_ALERTS: alerts, SCENA_TEST_OPENED: opened, PATH: run + delimiter + process.env.PATH }
  const cli = (...args: string[]) => execFileSync(binary, args, { encoding: 'utf8', env, timeout: 20_000 })
  const launch = (...args: string[]) => cli('open', '--no-browser', ...args).split('\n').find(line => line.startsWith('file://'))!
  const notices = () => existsSync(alerts) ? readFileSync(alerts, 'utf8') : ''
  const desktop = () => page.getByRole('menuitemcheckbox', { name: 'Desktop alerts' })
  const agent = () => page.getByRole('menuitemcheckbox', { name: 'Agent replies' })
  let reopenedContext: Awaited<ReturnType<typeof browser.newContext>> | undefined
  let bus: ChildProcess | undefined
  try {
    if (isLinux) {
      const socket = join(run, 'bus')
      env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=' + socket
      const ready = join(run, 'notifier-ready')
      const script = fileURLToPath(new URL('../../tests/fixtures/desktop-notifications.py', import.meta.url))
      const python = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim()
      const services = join(run, 'dbus-1', 'services')
      mkdirSync(services, { recursive: true })
      writeFileSync(join(services, 'org.freedesktop.Notifications.service'),
        `[D-BUS Service]\nName=org.freedesktop.Notifications\nExec="${python}" "${script}" "${alerts}" "${ready}" click\n`)
      // Exercise D-Bus automatic service activation as well as the native
      // Notify signature and action signals. This bus cannot contact the host.
      bus = spawn('dbus-daemon', ['--session', '--nofork', '--address=' + env.DBUS_SESSION_BUS_ADDRESS], {
        env: { ...env, XDG_DATA_HOME: run, XDG_DATA_DIRS: run }, stdio: 'ignore',
      })
      await expect.poll(() => existsSync(socket)).toBe(true)
    }
    writeFileSync(source, fixture)
    const launcher = launch(source)
    await page.goto(launcher)
    await controls(page)
    await expect(desktop()).toBeChecked()
    await expect(agent()).toBeChecked()
    await page.keyboard.press('Escape')
    const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    expect(snapshot.notification_preferences).toBeUndefined()
    const review = snapshot.review as string
    const ownerComment = await page.evaluate(async ({ revision, attempt }) => {
      const api = '/api' + location.pathname
      return fetch(api + '/threads', { method: 'POST', headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem(api),
      }, body: JSON.stringify({ revision, attempt, name: 'Marcos', body: 'Can we refine the heading?',
        target: { anchor: 'cutover', label: 'Cutover', quote: '', before: '', after: '', truncated: false } }) }).then(r => r.json())
    }, { revision: snapshot.revision, attempt: randomUUID() })
    const reference = review + '/' + ownerComment.thread
    const authorReply = await page.evaluate(async ({ thread, attempt }) => {
      const api = '/api' + location.pathname
      const response = await fetch(api + '/threads/' + thread + '/replies', { method: 'POST', headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem(api),
      }, body: JSON.stringify({ attempt, name: 'Marcos', body: 'My own reply' }) })
      return response.ok
    }, { thread: ownerComment.thread, attempt: randomUUID() })
    expect(authorReply).toBe(true)
    await page.close()
    await new Promise(resolve => setTimeout(resolve, 1200))
    expect(notices()).toBe('')

    const attempt = randomUUID()
    cli('threads', 'reply', reference, '--body', '<b>First line</b>\nprivate second line', '--attempt', attempt)
    cli('threads', 'reply', reference, '--body', '<b>First line</b>\nprivate second line', '--attempt', attempt)
    cli('threads', 'reply', reference, '--body', 'Another reply')
    cli('threads', 'reply', reference, '--body', 'Third reply')
    await expect.poll(notices).toContain('Third reply')
    await expect.poll(() => existsSync(opened)).toBe(true)
    expect(notices()).toContain('3 messages · Cutover')
    expect(notices()).toContain(isLinux ? 'Agent: &lt;b&gt;First line&lt;/b&gt;' : 'Agent: <b>First line</b>')
    expect(notices()).not.toContain('private second line')
    expect(notices().match(/^NOTICE$/gm)).toHaveLength(1)
    expect(notices().match(/First line/g)).toHaveLength(1)
    expect(notices()).not.toMatch(/#[0-9a-f]{64}/)

    reopenedContext = await browser.newContext()
    const reopened = await reopenedContext.newPage()
    const destination = readFileSync(opened, 'utf8').trim()
    await reopened.goto(isLinux ? pathToFileURL(destination).href : destination)
    await expect(reopened.getByRole('status', { includeHidden: true }).filter({ hasText: /^Ready$/ })).toBeAttached()
    const conversation = reopened.getByRole('article', { name: 'Conversation' })
    await expect(conversation.getByText('Third reply')).toBeVisible()
    await expect(reopened.getByRole('textbox', { name: 'Reply' })).toBeVisible()
    await expect(reopened).toHaveURL(new RegExp('/reviews/' + review + '\\?thread=' + ownerComment.thread + '$'))

    const reopenedOptions = reopened.getByRole('button', { name: 'Preview options' })
    await reopened.getByRole('button', { name: 'Close inbox' }).click()
    await controls(reopened)
    await reopened.getByRole('menuitemcheckbox', { name: 'Agent replies' }).click()
    await expect.poll(async () => reopened.evaluate(async () => {
      const api = '/api' + location.pathname
      return (await (await fetch(api, { headers: { Authorization: 'Bearer ' + sessionStorage.getItem(api) } })).json()).notification_preferences.agent_replies
    })).toBe(false)
    cli('threads', 'reply', reference, '--body', 'Silent agent reply')
    await new Promise(resolve => setTimeout(resolve, 1200))
    expect(notices().match(/^NOTICE$/gm)).toHaveLength(1)
    await reopenedOptions.click()
    await expect(reopened.getByRole('menuitemcheckbox', { name: 'Agent replies' })).not.toBeChecked()
    await reopened.getByRole('menuitemcheckbox', { name: 'Agent replies' }).click()
    await expect.poll(async () => reopened.evaluate(async () => {
      const api = '/api' + location.pathname
      return (await (await fetch(api, { headers: { Authorization: 'Bearer ' + sessionStorage.getItem(api) } })).json()).notification_preferences.agent_replies
    })).toBe(true)
    await reopenedOptions.click()
    await reopened.getByRole('menuitemcheckbox', { name: 'Desktop alerts' }).click()
    await expect.poll(async () => reopened.evaluate(async () => {
      const api = '/api' + location.pathname
      return (await (await fetch(api, { headers: { Authorization: 'Bearer ' + sessionStorage.getItem(api) } })).json()).notification_preferences.desktop_alerts
    })).toBe(false)
    cli('threads', 'reply', reference, '--body', 'Muted review reply')
    await new Promise(resolve => setTimeout(resolve, 1200))
    expect(notices().match(/^NOTICE$/gm)).toHaveLength(1)

    cli('stop')
    const restarted = launch('--review', review)
    await reopened.goto(restarted)
    await controls(reopened)
    await expect(reopened.getByRole('menuitemcheckbox', { name: 'Desktop alerts' })).not.toBeChecked()
    await expect(reopened.getByRole('menuitemcheckbox', { name: 'Agent replies' })).toBeDisabled()
    const otherSource = join(run, 'other.html')
    writeFileSync(otherSource, fixture)
    const other = await reopenedContext.newPage()
    await other.goto(launch(otherSource))
    await controls(other)
    await expect(other.getByRole('menuitemcheckbox', { name: 'Desktop alerts' })).toBeChecked()
    await expect(other.getByRole('menuitemcheckbox', { name: 'Agent replies' })).toBeChecked()
    const otherReview = await other.evaluate(async () => (await (await fetch('/api' + location.pathname)).json()).review)
    cli('threads', 'comment', otherReview, '--anchor', 'cutover', '--body', 'Another review still alerts')
    await expect.poll(notices).toContain('Another review still alerts')
  } finally {
    await reopenedContext?.close()
    if (existsSync(join(profile, 'owner.json'))) cli('stop')
    bus?.kill()
    rmSync(run, { recursive: true, force: true })
  }
})
