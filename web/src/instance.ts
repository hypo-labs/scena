// The host supplies the same metadata for the app and the public slide player.
function metadata(key: string) {
  return globalThis.document?.head.querySelector<HTMLMetaElement>(`meta[name="scena-${key}"]`)?.content
}

const name = metadata('name')
const icon = metadata('icon')
const darkIcon = metadata('icon-dark')
const logo = metadata('logo')
const darkLogo = metadata('logo-dark')

export const instanceName = name || 'Scena'
export const customIdentity = Boolean(name || icon || darkIcon || logo || darkLogo)

export function artwork(theme: 'light' | 'dark') {
  return {
    icon: (theme === 'dark' && darkIcon) || icon || darkIcon,
    logo: (theme === 'dark' && darkLogo) || logo || darkLogo,
  }
}
