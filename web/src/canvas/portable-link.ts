// A portable drawing can contain ordinary web links. Scena board capabilities
// are navigation credentials, so strip them from all interchange formats.
export function portableLink(value: string | undefined) {
  if (!value) return undefined
  if (/^#[a-zA-Z0-9_-]{1,128}$/.test(value)) return value
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined
    const scenaRoute = /^\/(?:boards|reviews|preview)\//.test(url.pathname)
    if (scenaRoute) {
      if (/^#[a-f0-9]{64}$/i.test(url.hash)) url.hash = ''
      for (const key of ['token', 'access_token', 'credential', 'grant', 'reload', 'connect', 'proof', 'key']) url.searchParams.delete(key)
    }
    return url.href
  } catch { return undefined }
}
