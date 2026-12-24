import { chromium, expect } from '@playwright/test'
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// Optional browser leg of scripts/qa-mcp, against its disposable HTTPS server.
export async function verifyApp(client, review_id, canvas_id) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const [bundle] = await build({
    root, configFile: false, logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, lib: { entry: 'e2e/mcp-host.mjs', formats: ['iife'], name: 'Host' } },
  })
  const { tools } = await client.listTools()
  const tool = name => tools.find(t => t.name === name)
  const uri = tool('show_review')._meta.ui.resourceUri
  const { contents: [resource] } = await client.readResource({ uri })
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 720, height: 540 } })
    page.setDefaultTimeout(10000)
    page.on('pageerror', error => console.error(error.message))
    await page.route('**/*', route => {
      const url = route.request().url()
      if (url === 'https://host.test/') return route.fulfill({ contentType: 'text/html',
        body: '<body style="margin:0"><iframe sandbox="allow-scripts allow-same-origin" style="border:0;width:100%;height:100%"></iframe></body>' })
      if (url === 'https://app.test/') return route.fulfill({ contentType: 'text/html', body: resource.text,
        headers: { 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:" } })
      return route.abort()
    })
    await page.exposeBinding('forward', ({ frame }, params) => {
      expect(frame).toBe(page.mainFrame())
      expect(tool(params.name)._meta.ui.visibility).toContain('app')
      return client.callTool(params)
    })
    async function display(name, args) {
      await page.goto('https://host.test/')
      await page.addScriptTag({ content: bundle.output[0].code })
      const result = await client.callTool({ name, arguments: args })
      await page.evaluate(data => window.display(data), { tool: tool(name), args, result })
      return page.frameLocator('iframe')
    }
    async function proof(name) {
      if (process.env.SCENA_MCP_PROOF) await page.screenshot({ path: join(process.env.SCENA_MCP_PROOF, name + '.png') })
    }
    const home = await display('open_scena', {})
    await home.getByRole('textbox', { name: 'Brief' }).fill('Outline the release plan for our team.')
    await home.getByRole('button', { name: 'Paper', exact: true }).click()
    await expect(home.getByRole('textbox', { name: 'Prompt' })).toHaveValue(/taste-paper/)
    await proof('create')
    await home.getByRole('button', { name: 'Canvas', exact: true }).click()
    await home.getByRole('button', { name: 'Blank canvas' }).click()
    await home.getByLabel('Title').fill('Integration board')
    const org = home.getByLabel('Organization')
    await expect(org).toBeEnabled()
    await org.selectOption({ index: 1 })
    await home.getByRole('button', { name: 'Create private canvas' }).click()
    await expect(home.getByRole('heading', { name: 'Integration board' })).toBeVisible()
    await expect(home.getByText('This canvas is empty.')).toBeVisible()
    await proof('blank')
    const inline = await client.callTool({ name: 'get_guide', arguments: { topic: 'starter-inline' } })
    const draft = await display('inspect_html', { html: inline.structuredContent.content })
    await expect(draft.getByText('Unpublished')).toBeVisible()
    const scene = draft.frameLocator('iframe')
    await scene.getByText('Private cabin').click()
    await expect(scene.getByText('€210')).toBeVisible()
    await proof('draft')
    const view = await display('show_review', { review_id })
    const heading = view.frameLocator('iframe').getByRole('heading')
    await expect(heading).toHaveText('Release plan')
    await expect.poll(() => heading.evaluate(async el => {
      await el.ownerDocument.fonts.ready
      return Array.from(el.ownerDocument.fonts).some(font => font.family.includes('Fraunces') && font.status === 'loaded')
    })).toBe(true)
    await proof('review')
    await view.getByRole('button', { name: 'Feedback' }).click()
    await view.getByLabel('Comment', { exact: true }).fill('Verified in the MCP App')
    await view.getByRole('button', { name: 'Send comment' }).click()
    await expect(view.locator('article').getByText('Verified in the MCP App', { exact: true })).toBeVisible()
    await proof('discussion')
    const board = await display('read_canvas', { canvas_id })
    await board.getByRole('button', { name: 'Add note' }).click()
    await board.getByRole('textbox').fill('Added through the MCP App')
    await board.getByRole('button', { name: 'Save' }).click()
    // The optimistic note exists while saving. Wait for the persisted selection.
    await expect(board.getByRole('button', { name: 'Resize object' })).toBeVisible()
    await expect(board.getByRole('button', { name: 'Added through the MCP App' })).toBeVisible()
    const state = await client.callTool({ name: 'read_canvas', arguments: { canvas_id } })
    expect(state.structuredContent.objects.some(item => item.text === 'Added through the MCP App')).toBe(true)
    const note = state.structuredContent.objects.find(item => item.text === 'Added through the MCP App')
    await board.getByRole('button', { name: note.text }).press('Shift+ArrowRight')
    await expect.poll(async () => {
      const latest = await client.callTool({ name: 'read_canvas', arguments: { canvas_id } })
      return latest.structuredContent.objects.find(item => item.id === note.id)?.x
    }).toBe(note.x + 10)
    await expect(board.getByRole('button', { name: note.text })).toBeVisible()
    await expect(board.getByRole('button', { name: 'Resize object' })).toBeVisible()
    await proof('canvas')
    console.log('Authenticated MCP Apps bridge, interactive draft, taste preview, persisted comment and canvas movement passed')
  } catch (error) {
    console.error(await browser.contexts()[0]?.pages()[0]?.frames()[1]?.locator("body").innerText())
    throw error
  } finally {
    await browser.close()
  }
}
