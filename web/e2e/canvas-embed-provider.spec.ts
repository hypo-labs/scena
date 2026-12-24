import { expect, test } from '@playwright/test'
import { provider } from '../src/canvas/web-embed-provider'
import { withBoard } from './canvas-fixture'

const mappings = [
  ['https://giphy.com/gifs/confused-flying-YsTs5ltWtEhnq', 'https://giphy.com/embed/YsTs5ltWtEhnq'],
  ['https://stackblitz.com/edit/angular?file=src/main.ts', 'https://stackblitz.com/edit/angular?embed=1'],
  ['https://stackblitz.com/github/astro-js/astro-theme-starter', 'https://stackblitz.com/github/astro-js/astro-theme-starter?embed=1'],
  ['https://val.town/v/user.val', 'https://www.val.town/embed/user.val'],
  ['https://www.val.town/x/valdottown/hello-embed/embed.tsx', 'https://www.val.town/embed/x/valdottown/hello-embed/embed.tsx'],
  ['https://company.simplepdf.eu/editor', 'https://company.simplepdf.eu/editor'],
  ['https://company.simplepdf.com/en/documents/a-b-c', 'https://company.simplepdf.com/en/documents/a-b-c'],
  ['https://forms.microsoft.com/Pages/ResponsePage.aspx?id=abc', 'https://forms.microsoft.com/Pages/ResponsePage.aspx?id=abc&embed=true'],
  ['https://forms.office.com/r/abc', 'https://forms.office.com/r/abc?embed=true'],
  ['https://forms.cloud.microsoft/Pages/ResponsePage.aspx?id=abc', 'https://forms.cloud.microsoft/Pages/ResponsePage.aspx?id=abc&embed=true'],
  ['https://www.reddit.com/r/redditdev/comments/16tqlth/updating_api_user_setting_fields/', 'https://embed.reddit.com/r/redditdev/comments/16tqlth/updating_api_user_setting_fields/?embed=true'],
  ['https://gist.github.com/octocat/6cad326836d38bd3a7ae', 'https://gist.github.com/octocat/6cad326836d38bd3a7ae.js'],
  ['https://link.excalidraw.com/readonly/abc', 'https://link.excalidraw.com/p/readonly/abc'],
  ['https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'],
  ['https://www.youtube.com/embed/videoseries?list=abc', 'https://www.youtube-nocookie.com/embed/videoseries?list=abc'],
  ['https://vimeo.com/76979871', 'https://player.vimeo.com/video/76979871'],
  ['https://drive.google.com/file/d/abc/view', 'https://drive.google.com/file/d/abc/preview'],
  ['https://docs.google.com/document/d/abc/edit', 'https://docs.google.com/document/d/abc/preview'],
  ['https://www.instagram.com/p/abc/', 'https://www.instagram.com/p/abc/embed/'],
  ['https://x.com/user/status/123', 'https://platform.twitter.com/embed/Tweet.html?id=123&dnt=true'],
  ['https://figma.com/design/abc/Drawing?node-id=1%3A2', 'https://www.figma.com/embed?embed_host=scena&url=https%3A%2F%2Fwww.figma.com%2Fdesign%2Fabc%2FDrawing%3Fnode-id%3D1%253A2'],
] as const
const rejected = [
  'https://giphy.com.evil.example/embed/abc',
  'https://user@giphy.com/embed/abc',
  'http://stackblitz.com/edit/angular',
  'https://stackblitz.com:8443/edit/angular',
  'https://www.val.town/embed/new?code=evil',
  'https://company.simplepdf.eu.evil.example/editor',
  'https://nested.company.simplepdf.eu/editor',
  'https://company.simplepdf.eu/editor?open=https://evil.example/file.pdf',
  'https://forms.microsoft.com/redirect?url=https://evil.example',
  'https://gist.github.com/user/id/extra',
  'https://link.excalidraw.com/redirect?url=https://evil.example',
]

test('maps supported provider links to canonical, safe embed endpoints', () => {
  for (const [link, embed] of mappings) expect(provider(link)?.src, link).toBe(embed)
  for (const link of rejected) expect(provider(link), link).toBeUndefined()
})

test('broker allows only canonical provider paths and leaves the shell policy isolated', async ({ request }) => {
  await withBoard(request, async origin => {
    const shell = await request.get(origin + '/')
    const shellPolicy = shell.headers()['content-security-policy']
    const previewOrigin = origin.replace('127.0.0.1', 'localhost')
    expect(shellPolicy).toContain(`frame-src ${previewOrigin};`)
    expect(shellPolicy).not.toContain('giphy.com')
    const broker = (url: string) => request.get(previewOrigin + '/preview/embed-provider?url=' + encodeURIComponent(url))
    for (const [, target] of mappings) {
      const response = await broker(target)
      expect(response.ok(), target).toBe(true)
      const policy = response.headers()['content-security-policy']
      expect(policy).toContain("default-src 'none'")
      if (target.includes('forms.office.com')) expect(policy).toContain('https://forms.cloud.microsoft')
      expect(await response.text()).toContain('target="external"')
    }
    for (const target of [...rejected,
      'https://www.figma.com/embed?embed_host=scena&url=https://evil.example/design/abc/Drawing',
      'https://www.figma.com/embed?embed_host=scena&url=https://www.figma.com.evil.example/design/abc/Drawing',
      'https://stackblitz.com/edit/angular?embed=1&initialpath=https://evil.example',
      'https://gist.github.com/user/id.js?file=https://evil.example',
      'https://embed.reddit.com/r/a/comments/b/?embed=true&redirect=https://evil.example',
    ]) expect((await broker(target)).status(), target).toBe(400)
  })
})

test('opens a Gist widget only on explicit activation inside an opaque document', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    let loaded = 0, unexpected = 0
    await page.route('https://gist.github.com/octocat/6cad326836d38bd3a7ae.js', route => {
      loaded++
      return route.fulfill({ contentType: 'text/javascript', body: `let storage = 'accessible'; try { localStorage.setItem('scena', 'test') } catch { storage = 'blocked' } let parentAccess = 'accessible'; try { void parent.document.body } catch { parentAccess = 'blocked' } document.body.textContent = 'Storage ' + storage + ', parent ' + parentAccess; fetch('https://evil.example/').catch(() => {})` })
    })
    await page.route('https://evil.example/**', route => { unexpected++; return route.abort() })
    expect((await request.post(origin + '/api/boards/' + initial.id, { data: { version: initial.version, put: [{ id: 'gist', kind: 'embed', x: 100, y: 100, w: 440, h: 280, link: 'https://gist.github.com/octocat/6cad326836d38bd3a7ae' }] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    const card = page.locator('[data-kind="embed"]')
    await card.getByRole('button', { name: 'Activate embed' }).click()
    const broker = card.frameLocator('iframe')
    const activate = broker.getByRole('link', { name: 'Load gist.github.com' })
    await expect(activate).toBeVisible()
    await expect(activate).toHaveCSS('border-radius', '9px')
    await expect(activate).toHaveCSS('min-height', '44px')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(activate).toHaveCSS('background-color', 'rgb(241, 177, 141)')
    await expect(activate).toHaveCSS('color', 'rgb(50, 29, 19)')
    expect(loaded).toBe(0)
    await activate.click()
    await expect(broker.frameLocator('iframe').getByText('Storage blocked, parent blocked')).toBeVisible()
    expect(loaded).toBe(1)
    expect(unexpected).toBe(0)
  })
})

test('YouTube navigation sends the preview origin without the board path or credentials', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    let referrer: string | undefined
    await page.route('https://www.youtube-nocookie.com/**', async route => {
      referrer = (await route.request().allHeaders()).referer
      return route.fulfill({ contentType: 'text/html', body: '<h1>Video</h1>' })
    })
    expect((await request.post(origin + '/api/boards/' + initial.id, { data: { version: initial.version, put: [{ id: 'video', kind: 'embed', x: 100, y: 100, w: 440, h: 280, link: 'https://youtu.be/dQw4w9WgXcQ' }] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    const card = page.locator('[data-kind="embed"]')
    await card.getByRole('button', { name: 'Activate embed' }).click()
    const broker = card.frameLocator('iframe')
    await expect(broker.getByRole('link', { name: 'Load www.youtube-nocookie.com' })).toBeVisible()
    expect(referrer).toBeUndefined()
    await broker.getByRole('link', { name: 'Load www.youtube-nocookie.com' }).click()
    await expect(broker.frameLocator('iframe').getByText('Video')).toBeVisible()
    const brokerUrl = new URL((await card.locator('iframe').getAttribute('src'))!)
    expect(referrer).toBe(brokerUrl.origin + '/')
  })
})
