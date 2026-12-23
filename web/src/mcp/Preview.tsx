import DOMPurify from 'dompurify'
import { useMemo } from 'react'

// Parse into an inert template. In particular, even parsing in a detached
// document can otherwise start image loads before sanitization.
function template(html: string) {
  const node = document.createElement('template')
  node.innerHTML = html
  return node
}

export function anchors(html: string): string[] {
  const found = new Map<string, number>()
  for (const element of Array.from(template(html).content.querySelectorAll('[data-scena-anchor]'))) {
    const value = element.getAttribute('data-scena-anchor') || element.id
    if (value.trim() && [...value].length <= 256) found.set(value, (found.get(value) ?? 0) + 1)
  }
  return [...found.keys()].filter(key => found.get(key) === 1)
}

const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"

function projection(html: string) {
  const content = template(html).content
  for (const image of Array.from(content.querySelectorAll('[src]'))) {
    if (image.localName !== 'img' || !/^data:image\/(?:png|gif|jpeg|webp|avif);base64,/i.test(image.getAttribute('src') ?? '')) {
      image.removeAttribute('src')
    }
  }
  // Keep authored layout. Remove all navigation, active media and submission
  // mechanisms. CSP confines CSS and embedded images inside the opaque frame.
  const cleaned = DOMPurify.sanitize(content, {
    USE_PROFILES: { html: true, svg: true },
    FORBID_TAGS: ['audio', 'video', 'source', 'track', 'form', 'input', 'textarea',
      'button', 'select', 'option', 'image', 'use', 'animate', 'set', 'foreignObject'],
    FORBID_ATTR: ['href', 'xlink:href', 'srcset', 'ping', 'action', 'formaction', 'target',
      'download', 'contenteditable', 'autofocus', 'popover', 'tabindex', 'background'],
    ALLOW_DATA_ATTR: false,
  })
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><style>body{overflow-wrap:anywhere}img{max-width:100%}</style>${cleaned}`
}

export function Preview({ html }: { html: string }) {
  const source = useMemo(() => projection(html), [html])
  return <iframe title="Static artifact preview" sandbox="" referrerPolicy="no-referrer"
    style={{ width: '100%', height: '100%', border: 0, background: 'white', display: 'block' }}
    srcDoc={source} />
}
