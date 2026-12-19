type Embed = { title: string, src: string, forms?: boolean }
const safeId = (value: string | null | undefined, max = 160) => value && /^[\w-]+$/.test(value) && value.length <= max ? value : undefined
const safeSegment = (value: string | undefined) => value && value !== '.' && value !== '..' && /^[\w.$-]{1,160}$/.test(value) ? value : undefined
const simplePdfHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.simplepdf\.(?:eu|com)$/

function safeProviderUrl(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url
  } catch { /* Invalid URL. */ }
}
function simplePdfDocument(value: string) {
  const url = safeProviderUrl(value)
  return url && url.hostname === 'cdn.simplepdf.com' && /^\/simple-pdf\/assets\/(?:[\w.-]+\/)*[\w.-]+\.pdf$/i.test(url.pathname) && !url.search && !url.hash ? url.href : undefined
}

// Only generate canonical provider destinations. The preview broker validates
// them independently, including the nested Figma and SimplePDF arguments.
export function provider(link: string | undefined): Embed | undefined {
  if (!link || link.length > 4096) return
  const url = safeProviderUrl(link)
  if (!url) return
  const host = url.hostname.replace(/^www\./, '')
  const path = url.pathname.split('/').slice(1)
  if (path.at(-1) === '') path.pop()
  if (path.some(segment => !segment)) return
  const [first, second, third, fourth] = path
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com') {
    const video = safeId(host === 'youtu.be' ? first : url.searchParams.get('v') ?? (['embed', 'shorts', 'live'].includes(first ?? '') ? second : undefined))
    const list = safeId(url.searchParams.get('list'))
    if (video && video !== 'videoseries') return { title: 'YouTube', src: `https://www.youtube-nocookie.com/embed/${video}` }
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
  if (host === 'figma.com' && ['file', 'design', 'proto', 'board', 'slides'].includes(first ?? '') && safeId(second)) {
    const source = new URL(`https://www.figma.com/${first}/${second}/${safeSegment(third) ?? 'Drawing'}`)
    for (const key of ['node-id', 'starting-point-node-id', 'page-id']) {
      const value = url.searchParams.get(key)
      if (value && /^[a-zA-Z0-9:_-]{1,160}$/.test(value)) source.searchParams.set(key, value)
    }
    return { title: 'Figma', src: `https://www.figma.com/embed?embed_host=scena&url=${encodeURIComponent(source.href)}` }
  }
  if (host === 'instagram.com') {
    const type = ['p', 'reels', 'reel', 'tv'].includes(first ?? '') ? first : second
    const id = safeId(type === first ? second : third)
    if (type && id && ['p', 'reels', 'reel', 'tv'].includes(type)) return { title: 'Instagram', src: `https://www.instagram.com/${type === 'reels' ? 'reel' : type}/${id}/embed/` }
  }
  if (host === 'twitter.com' || host === 'x.com') {
    const id = safeId(second === 'status' ? third : fourth)
    if (id && /^\d+$/.test(id)) return { title: 'X', src: `https://platform.twitter.com/embed/Tweet.html?id=${id}&dnt=true` }
  }
  if (host === 'giphy.com' && ['gifs', 'clips', 'embed'].includes(first ?? '') && path.length === 2) {
    const id = second?.split('-').at(-1)
    if (id && /^[a-zA-Z0-9]{1,80}$/.test(id)) return { title: 'GIPHY', src: `https://giphy.com/embed/${id}` }
  }
  if (host === 'stackblitz.com') {
    const edit = first === 'edit' && path.length === 2 && safeId(second)
    const github = (first === 'github' || first === 'github.com') && path.length >= 3 && safeId(second) && safeSegment(third) && path.slice(3).every(safeSegment) && path.length <= 16
    if (edit || github) return { title: 'StackBlitz', src: `https://stackblitz.com/${github ? ['github', ...path.slice(1)].join('/') : path.join('/')}?embed=1` }
  }
  if (host === 'val.town') {
    const route = first === 'embed' ? path.slice(1) : path
    if (route[0] === 'v') route.shift()
    const legacy = route.length === 1 && /^[a-zA-Z_$][\w$]{0,79}\.[a-zA-Z_$][\w$]{0,79}$/.test(route[0] ?? '')
    const project = route[0] === 'x' && route.length >= 3 && route.length <= 16 && safeId(route[1]) && route.slice(2).every(safeSegment)
    if (legacy || project) return { title: 'Val Town', src: `https://www.val.town/embed/${route.join('/')}` }
  }
  if (simplePdfHost.test(url.hostname)) {
    const editor = path.length === 0 || path.length === 1 && first === 'editor'
    const document = path.length === 3 && /^[a-z]{2}$/.test(first ?? '') && second === 'documents' && safeId(third)
    if (editor || document) {
      const open = url.searchParams.get('open')
      const pdf = open && simplePdfDocument(open)
      if (open && (!editor || !pdf)) return
      const target = new URL(`https://${url.hostname}/${path.join('/')}`)
      if (pdf) target.searchParams.set('open', pdf)
      return { title: 'SimplePDF', src: target.href, forms: true }
    }
  }
  if (host === 'forms.microsoft.com' || host === 'forms.office.com' || host === 'forms.cloud.microsoft') {
    const response = first === 'Pages' && second?.toLowerCase() === 'responsepage.aspx' && path.length === 2 && safeId(url.searchParams.get('id'), 512)
    if (response) return { title: 'Microsoft Forms', src: `https://${host}/Pages/ResponsePage.aspx?id=${response}&embed=true`, forms: true }
    if (first === 'r' && path.length === 2 && safeId(second)) return { title: 'Microsoft Forms', src: `https://${host}/r/${second}?embed=true`, forms: true }
  }
  if (host === 'reddit.com' || host === 'embed.reddit.com') {
    if (first === 'r' && third === 'comments' && safeId(second) && safeId(fourth) && path.length >= 4 && path.length <= 6 && path.slice(4).every(segment => safeId(segment))) {
      return { title: 'Reddit', src: `https://embed.reddit.com/${path.join('/')}/?embed=true` }
    }
  }
  if (host === 'gist.github.com' && path.length === 2 && safeId(first)) {
    const id = safeId(second?.replace(/\.js$/, ''))
    if (id) return { title: 'GitHub Gist', src: `https://gist.github.com/${first}/${id}.js` }
  }
  if (host === 'link.excalidraw.com') {
    const id = path.length === 2 && first === 'readonly' ? second : path.length === 3 && first === 'p' && second === 'readonly' ? third : undefined
    if (safeId(id)) return { title: 'Excalidraw', src: `https://link.excalidraw.com/p/readonly/${id}` }
  }
}
