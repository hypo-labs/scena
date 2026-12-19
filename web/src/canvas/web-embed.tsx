import { Globe, ExternalLink, Play, X } from 'lucide-react'
import { useState } from 'react'
import { buttonClass } from '../ui/review-controls'
import type { Bounds, CanvasObject } from './model'
import { ResizeHandle } from './marks'
import { zoomStyle } from './zoom-style'
import { useObjectLayer } from './layers'
import { objectTransform } from './marks'
import './web-embed.css'

import { provider } from './web-embed-provider'

const previewOrigin = document.querySelector('meta[name="scena-preview-origin"]')?.getAttribute('content') || location.origin

export function safeWebAddress(value: string | undefined) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch { /* Invalid link. */ }
}

export function WebEmbed({ object, bounds, scale, selected, canEdit, interactive, onActivate, style, clipPath }: {
  object: CanvasObject & { link?: string }, bounds: Bounds, scale: number, selected?: boolean, canEdit: boolean,
  interactive: boolean, onActivate?: () => void, style?: React.CSSProperties, clipPath?: string,
}) {
  const layer = useObjectLayer(object.id)
  const supported = provider(object.link)
  const url = safeWebAddress(object.link)
  const [activated, setActivated] = useState(false)
  const visible = interactive && activated && supported
  const title = supported?.title ?? object.text ?? (url ? new URL(url).hostname : 'Web embed')
  return <article className="canvas-object canvas-web-embed" data-object={object.id} data-kind="embed" data-selected={selected || undefined}
    style={{ ...zoomStyle(scale), left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, clipPath, zIndex: layer, transform: objectTransform(object), ...style }}>
    {visible ? <iframe title={title} src={previewOrigin + "/preview/embed-provider?url=" + encodeURIComponent(supported.src)} loading="lazy" referrerPolicy="no-referrer"
      sandbox={'allow-scripts allow-same-origin allow-presentation' + (supported.forms ? ' allow-forms' : '')} allow="fullscreen; encrypted-media; picture-in-picture" allowFullScreen /> :
      <div className="canvas-embed-placeholder"><Globe aria-hidden="true"/><strong>{title}</strong>{url && <span>{new URL(url).hostname}</span>}</div>}
    <div className="canvas-embed-controls" data-ui>
      {supported && <button className={buttonClass} type="button" title={visible ? 'Close embed' : 'Activate embed'} aria-label={visible ? 'Close embed' : 'Activate embed'} onClick={event => {
        event.stopPropagation(); setActivated(!visible); if (!visible) onActivate?.()
      }}>{visible ? <X/> : <Play/>}</button>}
      {url && <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className={buttonClass} title="Open web link" aria-label="Open web link" onClick={event => event.stopPropagation()}><ExternalLink/></a>}
    </div>
    {selected && canEdit && <ResizeHandle/>}
  </article>
}
