// The app decides between light and dark, and gives the page its appearance, which Scena follows
// when it is set to "Automatic". A choice kept from Scena's own menu would hold against it, so
// none is kept here: this storage is the app's web view's, not a browser's.
;(() => {
  if (!/^https?:$/.test(location.protocol)) return
  try { localStorage.removeItem('scena/review-theme') } catch {}
})();

// Tells the app when the page has stopped changing its looks. On the way to a canvas it goes
// through the launcher, an unthemed page and a loading screen, which the app covers. This runs
// in a script world of the app's own: neither the page nor an artifact in it can send the word.
(() => {
  if (!/^https?:$/.test(location.protocol)) return
  const QUIET = 180 // Longer than the loading screen takes to fade.
  let timer
  const settled = () => {
    const root = document.getElementById('root')
    if (!root) return document.readyState === 'complete' // A sign-in page, for one.
    const opening = document.querySelector('.app-opening, .canvas-opening')
    return root.childElementCount > 0 && (!opening || opening.getAttribute('aria-hidden') === 'true')
  }
  const look = () => {
    if (!settled()) {
      clearTimeout(timer)
      timer = undefined
    } else timer ??= setTimeout(() => {
      watch.disconnect()
      webkit.messageHandlers.scena.postMessage('settled')
    }, QUIET)
  }
  const watch = new MutationObserver(look)
  watch.observe(document, { childList: true, subtree: true, attributeFilter: ['aria-hidden'] })
  addEventListener('load', look)
  look()
})()

// Tells the app where the page is, each time that changes. Scena moves between Home,
// a canvas and an artifact without loading anew, and the conversation follows what is shown.
;(() => {
  if (!/^https?:$/.test(location.protocol)) return
  let said
  const tell = () => {
    const now = location.origin + location.pathname
    if (now === said) return
    said = now
    webkit.messageHandlers.scena.postMessage('went ' + now)
  }
  addEventListener('popstate', tell)
  // The page's own script changes the address out of this world's sight: it is looked at.
  setInterval(tell, 300)
  tell()
})()

// Tells the app what is selected on the canvas, so that "this" means the same in the chat.
;(() => {
  if (!/^https?:$/.test(location.protocol)) return
  const LEAST = 80
  let sent = '[]', timer
  const words = element => {
    const text = (element.getAttribute('aria-label') || element.innerText || '').trim().split('\n')[0]
    return text.slice(0, 60)
  }
  const tell = () => {
    timer = undefined
    const found = new Map()
    for (const mark of document.querySelectorAll('[data-object][data-selected], .canvas-selection[data-object]')) {
      const id = mark.dataset.object
      const drawn = document.querySelector(`[data-object="${CSS.escape(id)}"][data-kind]`)
      if (!found.has(id)) found.set(id, { id, kind: drawn?.dataset.kind ?? '', label: words(drawn ?? mark) })
    }
    const now = JSON.stringify([...found.values()].slice(0, 200))
    if (now === sent) return
    sent = now
    webkit.messageHandlers.scena.postMessage('selected ' + now)
  }
  new MutationObserver(() => { timer ??= setTimeout(tell, LEAST) })
    .observe(document, { childList: true, subtree: true, attributeFilter: ['data-selected', 'data-object'] })
})()

// Tells the app when what Home lists changes: something was made, imported, renamed or deleted
// there. The app reads its own lists again, so that the sidebar says what the page says.
;(() => {
  if (!/^https?:$/.test(location.protocol)) return
  const LEAST = 700
  let known, timer
  const tell = () => {
    timer = undefined
    if (!document.querySelector('.catalog-main')) return void (known = undefined)
    // While the person searches, the list is only narrowed.
    if (document.querySelector('.catalog-search input, input.catalog-search')?.value) return
    const now = [...document.querySelectorAll('a.catalog-title')]
      .map(title => title.getAttribute('href') + ' ' + title.textContent).sort().join('\n')
    if (known !== undefined && now !== known) webkit.messageHandlers.scena.postMessage('listed')
    known = now
  }
  new MutationObserver(() => { timer ??= setTimeout(tell, LEAST) })
    .observe(document, { childList: true, subtree: true, characterData: true })
})()
