// A portable drawing can contain ordinary web links. Scena capabilities
// are navigation credentials, so strip them from all interchange formats.
export function portableLink(value: string | undefined) {
  if (!value) return undefined
  if (/^#[a-zA-Z0-9_-]{1,128}$/.test(value)) return value
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined
    const secretFragment = /^#[a-f0-9]{64}$/i.test(url.hash)
    if (url.pathname === '/' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && secretFragment) url.hash = ''
    const scenaRoute = /^\/(?:boards|reviews|preview|slides)\//i.test(decodeURIComponent(url.pathname))
    if (scenaRoute) {
      const secretKeys = ['token', 'access_token', 'credential', 'grant', 'reload', 'connect', 'proof', 'key', 'ticket', 'remote', 'pair', 'submission']
      const keys = [...url.searchParams.keys()]
      if (secretFragment || keys.some(key => ['remote', 'pair'].includes(key.toLowerCase()))) url.hash = ''
      for (const key of keys) if (secretKeys.includes(key.toLowerCase())) url.searchParams.delete(key)
    }
    return url.href
  } catch { return undefined }
}
