import { Globe, ExternalLink, Play, X } from 'lucide-react'
import { useState } from 'react'
import { buttonClass } from '../ui/review-controls'
import type { Bounds, CanvasObject } from './model'
import { ResizeHandle } from './marks'
import { zoomStyle } from './zoom-style'
import { useObjectLayer } from './layers'
import { objectTransform } from './marks'
import './web-embed.css'

type Embed = { title: string, src: string }
const previewOrigin = document.querySelector('meta[name="scena-preview-origin"]')?.getAttribute('content') || location.origin
const safeId = (value: string | null | undefined) => value && /^[\w-]{1,160}$/.test(value) ? value : undefined

export function provider(link: string | undefined): Embed | undefined {
  if (!link) return
  let url: URL
  try { url = new URL(link) } catch { return }
  if (url.protocol !== 'https:' || url.username || url.password) return
  const host = url.hostname.replace(/^www\./, '')
  const [first, second, third, fourth] = url.pathname.split('/').filter(Boolean)
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com') {
    const video = safeId(host === 'youtu.be' ? first : url.searchParams.get('v') ?? (['embed', 'shorts', 'live'].includes(first ?? '') ? second : undefined))
    const list = safeId(url.searchParams.get('list'))
    if (video) return { title: 'YouTube', src: `https://www.youtube-nocookie.com/embed/${video}` }
    if (list) return { title: 'YouTube playlist', src: `https://www.youtube-nocookie.com/embed/videoseries?list=${list}` }
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const id = safeId(first === 'video' ? second : first)
    if (id && /^\d+$/.test(id)) return { title: 'Vimeo', src: `https://player.vimeo.com/video/${id}` }
  }
  if (host === 'drive.google.com') {
    const id = safeId(first === 'file' && second === 'd' ? third : url.searchParams.get('id'))
    if (id) return { title: 'Google Drive', src: `https://drive.google.com/file/d/${id}/preview` }
  }
  if (host === 'docs.google.com' && ['document', 'spreadsheets', 'presentation'].includes(first ?? '') && second === 'd') {
    const id = safeId(third)
    if (id) return { title: 'Google Docs', src: `https://docs.google.com/${first}/d/${id}/preview` }
  }
  if (host === 'figma.com' && first && second) return { title: 'Figma', src: `https://www.figma.com/embed?embed_host=scena&url=${encodeURIComponent(url.href)}` }
  if (host === 'instagram.com') {
    const type = ['p', 'reels', 'reel', 'tv'].includes(first ?? '') ? first : second
    const id = safeId(type === first ? second : third)
    if (type && id && ['p', 'reels', 'reel', 'tv'].includes(type)) return { title: 'Instagram', src: `https://www.instagram.com/${type === 'reels' ? 'reel' : type}/${id}/embed/` }
  }
  if (host === 'twitter.com' || host === 'x.com') {
    const id = safeId(second === 'status' ? third : fourth)
    if (id && /^\d+$/.test(id)) return { title: 'X', src: `https://platform.twitter.com/embed/Tweet.html?id=${id}&dnt=true` }
  }
}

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
      sandbox="allow-scripts allow-same-origin allow-presentation" allow="fullscreen; encrypted-media; picture-in-picture" allowFullScreen /> :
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
