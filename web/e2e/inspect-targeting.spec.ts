import { scenaEnv } from './environment'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const binary = fileURLToPath(new URL('../../target/debug/scena', import.meta.url))
const artifact = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Inspect targets</title>
<style>
  html { color-scheme: light dark; }
  section, article, aside { padding: 12px; border: 1px solid #666; }
  svg { overflow: hidden; }
  button svg { display: block; }
</style>
<section data-scena-anchor="architecture">
  <div id="panel" role="tabpanel" aria-label="Architecture" tabindex="0">
    <article data-scena-anchor="deployment">
      <h3>Deployment <span>sequence</span></h3>
      <p>Read the <strong>traffic plan</strong> before switching.</p>
      <div><span id="connector">Review the handoff</span></div>
      <label for="confirm">Confirm deployment
        <svg width="14" height="14" aria-hidden="true"><circle r="6" cx="7" cy="7"/></svg>
      </label><input id="confirm" type="checkbox">
      <aside id="region">Verification</aside>
      <svg width="100" height="64" aria-label="Architecture diagram">
        <rect id="diagram-node" x="8" y="8" width="84" height="48" fill="#333"/>
      </svg>
      <button id="status" aria-label="Toggle status" aria-pressed="false">
        <svg width="24" height="24" aria-hidden="true"><circle r="10" cx="12" cy="12"/></svg>
      </button>
      <span role="slider" aria-label="Traffic share" aria-valuenow="50" tabindex="0">
        <svg width="18" height="18" aria-hidden="true"><circle r="8" cx="9" cy="9"/></svg>
      </span>
      <a data-scena-anchor="schedule" href="#schedule"><span>View schedule</span></a>
      <p id="schedule">Friday at noon</p>
    </article>
  </div>
</section>
<script>
  document.querySelector('#status').addEventListener('click', event => {
    const button = event.currentTarget
    button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') === 'false'))
  })
</script>
</html>`

test('picks nested content and keeps actions available in Browse', async ({ page }) => {
  const run = mkdtempSync(join(tmpdir(), 'scena-e2e-inspect-'))
  const profile = join(run, 'profile')
  const source = join(run, 'inspect-targets.html')
  const cliOptions = {
    encoding: 'utf8' as const,
    env: { ...scenaEnv, SCENA_PROFILE: profile, SCENA_CONFIG: join(run, 'config.json') },
    timeout: 20_000,
  }
  try {
    writeFileSync(source, artifact)
    const output = execFileSync(binary, ['open', '--no-browser', source], cliOptions)
    const launcher = output.split('\n').find(line => line.startsWith('file://'))
    if (!launcher) throw new Error('Scena did not print a file:// launcher')

    const picks: unknown[] = []
    await page.exposeFunction('recordInspectPick', (target: unknown) => { picks.push(target) })
    await page.addInitScript(() => {
      const probe = window as Window & { recordInspectPick?: (target: unknown) => void }
      window.addEventListener('message', event => {
        const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Artifact preview"]')
        if (!frame || event.source !== frame.contentWindow || typeof event.data !== 'string') return
        const message = JSON.parse(event.data)
        if (message.type === 'pick') probe.recordInspectPick?.(message.target)
      })
    })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
    await page.goto(launcher)
    await page.getByRole('dialog', { name: 'Your display name' }).getByRole('button', { name: 'Skip' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Ready$/ })).toBeAttached()
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    const inspect = page.getByRole('button', { name: 'Select element', exact: true })
    await inspect.click()
    await expect(inspect).toHaveAttribute('aria-busy', 'false')

    const preview = page.frameLocator('iframe[title="Artifact preview"]')
    await preview.locator('h3 span').hover()
    const heading = await preview.locator('h3').boundingBox()
    if (!heading) throw new Error('The nested heading has no layout box')
    await expect.poll(() => page.locator('[data-scena-outline]').boundingBox()).toEqual({
      x: expect.closeTo(heading.x, 0), y: expect.closeTo(heading.y, 0),
      width: expect.closeTo(heading.width, 0), height: expect.closeTo(heading.height, 0),
    })

    const outline = page.locator('[data-scena-outline]')
    const paragraph = preview.locator('p strong')
    await outline.evaluate(element => {
      element.addEventListener('transitionrun', () => element.setAttribute('data-travel-observed', ''))
    })
    await paragraph.hover()
    await expect(outline).toHaveAttribute('data-travel-observed', '')
    await expect(outline).toHaveCSS('background-color', 'rgba(67, 136, 252, 0.133)')
    await expect.poll(() => preview.locator('html').evaluate(() =>
      matchMedia('(prefers-color-scheme: dark)').matches)).toBe(false)

    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await preview.locator('h3 span').hover()
    await expect(outline).toHaveCSS('transition-duration', /^0s(?:, 0s)*$/)
    await expect.poll(() => preview.locator('html').evaluate(() =>
      matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    const targets = [
      { selector: 'h3 span', kind: 'element', tag: 'h3' },
      { selector: 'p strong', kind: 'element', tag: 'p' },
      { selector: '#connector', kind: 'element', tag: 'span' },
      { selector: 'label circle', kind: 'element', tag: 'label' },
      { selector: '#region', kind: 'element', tag: 'aside' },
      { selector: '#diagram-node', kind: 'element', tag: 'rect' },
      { selector: '#status circle', kind: 'element', tag: 'button' },
      { selector: '[role="slider"] circle', kind: 'element', tag: 'span' },
      { selector: 'a span', anchor: 'schedule' },
    ]
    for (const [index, { selector, ...target }] of targets.entries()) {
      await test.step(`Pick ${selector}`, async () => {
        if (index) {
          await page.getByRole('button', { name: 'Close comment draft' }).click()
          await inspect.click()
          await expect(inspect).toHaveAttribute('aria-busy', 'false')
        }
        await preview.locator(selector).click()
        await expect.poll(() => picks[index]).toMatchObject(target)
        await expect(page.getByRole('textbox', { name: 'Comment' })).toBeFocused()
      })
    }
    await expect(preview.locator('#confirm')).not.toBeChecked()
    const button = preview.getByRole('button', { name: 'Toggle status' })
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    expect(await preview.locator('#schedule').evaluate(() => location.hash)).toBe('')

    await page.getByRole('button', { name: 'Close comment draft' }).click()
    await inspect.click()
    await expect(inspect).toHaveAttribute('aria-busy', 'false')
    await preview.locator('#panel').press('Enter')
    await expect.poll(() => picks[targets.length]).toMatchObject({ kind: 'element', tag: 'div' })
    await page.getByRole('button', { name: 'Close comment draft' }).click()
    await inspect.click()
    await expect(inspect).toHaveAttribute('aria-busy', 'false')
    await button.press('Escape')
    await expect(inspect).toBeFocused()
    await expect(inspect).toHaveAttribute('aria-pressed', 'false')
    await preview.locator('#status circle').click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(picks).toHaveLength(targets.length + 1)
  } finally {
    if (existsSync(join(profile, 'owner.json'))) execFileSync(binary, ['stop'], cliOptions)
    rmSync(run, { recursive: true, force: true })
  }
})
