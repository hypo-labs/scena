// jsdom reflects the open attribute but does not implement these dialog methods.
export function installDialogMethods() {
  const dialog = HTMLDialogElement.prototype
  dialog.show = function () { this.open = true }
  dialog.showModal = dialog.show
  dialog.close = function () { this.open = false }
  return () => {
    for (const method of ['show', 'showModal', 'close']) Reflect.deleteProperty(dialog, method)
  }
}
