import DOMPurify from 'dompurify'
import { useLayoutEffect, useMemo, useRef } from 'react'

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

const referrer = '<meta name="referrer" content="no-referrer">'
const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"

function projection(html: string, targets?: string[]) {
  // Read raw values before sanitization strips data attributes and trims IDs.
  // Keep the mapping outside the document. No authored value enters our CSS.
  const purifier = DOMPurify(window)
  const markers = new Map<Element, number>()
  if (targets) {
    const numbers = new Map(targets.map((name, index) => [name, index]))
    purifier.addHook('beforeSanitizeAttributes', node => {
      if (node.nodeType !== 1 || !node.hasAttribute('data-scena-anchor')) return
      const index = numbers.get(node.getAttribute('data-scena-anchor') || node.id)
      if (index !== undefined) markers.set(node, index)
    })
  }
  // Keep document language, direction, body classes and styles. The view CSP
  // also blocks remote loads during parsing, before the opaque frame exists.
  const root = purifier.sanitize(html, {
    WHOLE_DOCUMENT: true,
    RETURN_DOM: true,
    USE_PROFILES: { html: true, svg: true },
    FORBID_TAGS: ['audio', 'video', 'source', 'track', 'form', 'meta', 'link', 'base',
      'image', 'use', 'animate', 'set', 'foreignObject'],
    FORBID_ATTR: ['href', 'xlink:href', 'srcset', 'ping', 'action', 'formaction', 'target',
      'download', 'contenteditable', 'autofocus', 'popover', 'tabindex', 'background'],
    ALLOW_DATA_ATTR: false,
  })
  if (!root) return '<!doctype html><p>Open Scena to preview this document.</p>'
  for (const image of Array.from(root.querySelectorAll('[src]'))) {
    if (image.localName !== 'img' || !/^data:image\/(?:png|gif|jpeg|webp|avif);base64,/i.test(image.getAttribute('src') ?? '')) {
      image.removeAttribute('src')
    }
  }
  for (const control of Array.from(root.querySelectorAll('button, input, select, textarea'))) {
    // Native choices and CSS :checked work without script or submission.
    // Never enable fields that can collect typed, uploaded or autofilled data.
    if (control.matches('input[type="checkbox" i], input[type="radio" i]')) {
      control.setAttribute('autocomplete', 'off')
      continue
    }
    control.setAttribute('disabled', '')
  }
  const head = root.querySelector('head')
  if (!head) return '<!doctype html><p>Open Scena to preview this document.</p>'
  head.insertAdjacentHTML('afterbegin', `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${referrer}<style>body{overflow-wrap:anywhere}img{max-width:100%}</style>`)
  // Scroll-reveal scripts cannot run in this sandbox. Show their content
  // without disabling CSS-only animations or exposing explicitly hidden nodes.
  if (html.includes('IntersectionObserver') && root.querySelector('.reveal')) {
    const fallback = document.createElement('style')
    fallback.textContent = '.reveal:not([hidden],[aria-hidden="true"]){opacity:1!important;transform:none!important}'
    head.append(fallback)
  }
  for (const [node, index] of markers) node.setAttribute('data-feedback-index', String(index))
  return '<!doctype html>' + root.outerHTML
}

// Snap once on layout, then let the reader scroll away to inspect context.
// Only a trusted numeric index is interpolated, never an anchor name.
function highlight(source: string, index: number) {
  return source.replace(referrer, `${referrer}<style>
    html{scroll-snap-type:y mandatory;animation:scena-release .2s step-end forwards}
    @keyframes scena-release{to{scroll-snap-type:none}}
    [data-feedback-index="${index}"]{
      scroll-snap-align:center!important;
      outline:3px solid #ae421e!important;outline-offset:2px!important;
      box-shadow:0 0 0 6px #fffaf4!important
    }
  </style>`)
}

export function Preview({ html, targets, selected }: { html: string, targets?: string[], selected?: string }) {
  const projected = useMemo(() => projection(html, targets), [html, targets])
  const index = targets && selected ? targets.indexOf(selected) : -1
  const source = useMemo(() => index < 0 ? projected : highlight(projected, index), [projected, index])
  const ref = useRef<HTMLIFrameElement>(null)
  useLayoutEffect(() => {
    const frame = ref.current
    const stage = frame?.parentElement
    if (!frame || !stage) return
    // Nested, auto-sized hosts can leave a percentage-height iframe at its
    // intrinsic 150px. Measure the stage, never the untrusted document.
    const fit = () => {
      const height = stage.clientHeight
      if (height > 0) frame.style.height = height + 'px'
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])
  return <iframe ref={ref} title={targets ? 'Comment target preview' : 'Static artifact preview'} sandbox="" referrerPolicy="no-referrer"
    srcDoc={source} />
}
