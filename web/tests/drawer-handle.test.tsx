// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { DrawerHandle } from '../src/threads/drawer-handle'
import type { DrawerSize } from '../src/threads/thread-panel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function setup(size: DrawerSize = 'medium', reduced = false) {
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  const drawerRef = createRef<HTMLDialogElement>()
  const onSize = vi.fn()
  const onClose = vi.fn()
  render(<dialog ref={drawerRef} open aria-label="Inbox">
    <DrawerHandle drawerRef={drawerRef} size={size} onSize={onSize} onClose={onClose} />
  </dialog>)
  const drawer = screen.getByRole('dialog', { name: 'Inbox' })
  const handle = drawer.querySelector<HTMLElement>('[aria-hidden]')
  if (!handle) throw new Error('Missing drawer handle')
  Object.defineProperty(drawer, 'offsetHeight', { value: 600 })
  handle.setPointerCapture = vi.fn()
  const animation = { cancel: vi.fn(), onfinish: null as (() => void) | null }
  const animate = vi.fn(() => animation as unknown as Animation)
  drawer.animate = animate
  const pointer = (type: string, y: number, time: number, id = 1) => {
    const event = new PointerEvent(type, { bubbles: true, pointerId: id, isPrimary: true, clientY: y })
    Object.defineProperty(event, 'timeStamp', { value: time + 1 })
    fireEvent(handle, event)
  }
  pointer('pointerdown', 100, 0)
  return { drawer, pointer, onSize, onClose, animate, animation }
}

test('the drawer follows the captured finger and dismisses after a long pull', () => {
  const { drawer, pointer, onClose, animation } = setup()
  pointer('pointermove', 260, 400)
  expect(drawer.style.transform).toBe('translateY(160px)')
  pointer('pointermove', 340, 500)
  pointer('pointerup', 340, 510, 2)
  expect(drawer.style.transform).toBe('translateY(240px)')
  pointer('pointerup', 340, 700)
  pointer('lostpointercapture', 340, 701)
  expect(onClose).not.toHaveBeenCalled()
  animation.onfinish?.()
  expect(onClose).toHaveBeenCalledOnce()
})

test.each(['pointercancel', 'lostpointercapture'])('%s snaps back even after a long pull', type => {
  const { drawer, pointer, onClose, onSize, animate } = setup()
  pointer('pointermove', 400, 60)
  pointer(type, 400, 80)
  pointer('pointerup', 400, 90)
  expect(drawer.style.transform).toBe('')
  expect(animate).toHaveBeenCalledWith([{ transform: 'translateY(300px)' }, { transform: 'translateY(0)' }], expect.anything())
  expect(onClose).not.toHaveBeenCalled()
  expect(onSize).not.toHaveBeenCalled()
})

test('a short flick dismisses immediately with reduced motion, but a paused drag stays open', () => {
  const { pointer, onClose, animate, drawer } = setup('medium', true)
  pointer('pointermove', 160, 50)
  pointer('pointerup', 160, 300)
  expect(onClose).not.toHaveBeenCalled()
  expect(drawer.style.transform).toBe('')
  pointer('pointerdown', 100, 500)
  pointer('pointermove', 160, 550)
  pointer('pointerup', 160, 560)
  expect(onClose).toHaveBeenCalledOnce()
  expect(animate).not.toHaveBeenCalled()
})

test.each([['medium', 40, 'expanded'], ['expanded', 160, 'medium']] as const)(
  'preserves resizing from %s', (size, y, next) => {
    const { pointer, onSize, onClose } = setup(size)
    pointer('pointermove', y, 300)
    pointer('pointerup', y, 450)
    expect(onSize).toHaveBeenCalledWith(next)
    expect(onClose).not.toHaveBeenCalled()
  },
)
