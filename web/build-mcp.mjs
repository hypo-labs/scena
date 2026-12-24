// MCP hosts fetch one ui:// resource. Bundle the entire view without a CDN,
// external chunks or a separate web server on the operator's network.
import { writeFile } from 'node:fs/promises'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const result = await build({
  configFile: false,
  plugins: [react(), tailwindcss()],
  build: {
    write: false,
    license: true,
    lib: { entry: 'src/mcp/main.tsx', formats: ['iife'], name: 'Scena' },
    rolldownOptions: { output: { codeSplitting: false } },
  },
  define: { 'process.env.NODE_ENV': '"production"' },
})
const outputs = [result].flat().flatMap(bundle => bundle.output)
const script = outputs.find(item => item.type === 'chunk')
const style = outputs.find(item => item.type === 'asset' && item.fileName.endsWith('.css'))
const license = outputs.find(item => item.type === 'asset' && item.fileName.endsWith('license.md'))
if (!script || !style || !license || outputs.length !== 3) throw new Error('Expected MCP script, stylesheet and license notices')
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scena</title><style>${String(style.source).replace(/<\/style/gi, '<\\/style')}</style></head>
<body><div id="root"></div><script>${script.code.replace(/<\/script/gi, '<\\/script')}</script>
<pre hidden>${String(license.source).replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</pre></body></html>`
await writeFile('dist/mcp-app.html', html)
