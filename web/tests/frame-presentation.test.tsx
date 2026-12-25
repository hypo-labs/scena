// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { FramePresentation } from '../src/canvas/frame-presentation'
import type { Board, CanvasObject, Presence } from '../src/canvas/model'
import { BoardReviewSync } from '../src/review/board-review-sync'
import type { Snapshot } from '../src/review/use-review'
import { installDialogMethods } from './dialog'

vi.hoisted(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))
vi.stubGlobal('localStorage', jsdom.window.localStorage)
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
beforeAll(installDialogMethods)
afterAll(() => vi.unstubAllGlobals())
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
})

const opening: CanvasObject = { id: 'first', kind: 'frame', text: 'Opening', x: 0, y: 0, w: 640, h: 360 }
const detail: CanvasObject = { id: 'detail', kind: 'text', frame: 'first', text: 'First point', x: 20, y: 40, w: 300, h: 60, reveal_step: 2 }
const board: Board = {
  id: 'canvas', title: 'Plan', role: 'viewer', version: 1, context_key: 'plan', screenshots: [], presence: [],
  objects: [
    opening, detail,
    { ...detail, id: 'second-point', text: 'Second point', y: 120, reveal_step: 7 },
    { ...opening, id: 'draft', text: 'Draft', x: 700, slide_skip: true },
    { ...opening, id: 'last', text: 'Closing', x: 1400 },
  ],
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const status = () => screen.getByRole('status').textContent

function presentation(participants: Presence[] = []) {
  return {
    board, participants, presenceId: 'reader', initial: opening.id, saving: false, reads: new BoardReviewSync<Snapshot>(),
    onExit: vi.fn(), onSnapshot: vi.fn(), onUpdate: vi.fn(), onPlayback: vi.fn(), onReaction: vi.fn(),
    onJoin: vi.fn(), onHand: vi.fn(), onLaser: vi.fn(),
  }
}

test('keyboard navigation follows distinct reveal steps in both directions and skips omitted slides', async () => {
  const user = userEvent.setup()
  render(<FramePresentation {...presentation()} />)
  expect(status()).toBe('Opening, slide 1 of 2, reveal 0 of 2')
  await user.keyboard('{ArrowRight}')
  expect(screen.getByText('First point')).toBeTruthy()
  expect(screen.queryByText('Second point')).toBeNull()
  await user.keyboard('{PageDown}')
  expect(screen.getByText('Second point')).toBeTruthy()
  await user.keyboard('{ArrowRight}')
  expect(status()).toBe('Closing, slide 2 of 2')
  expect(button('Next').disabled).toBe(true)
  await user.keyboard('{ArrowLeft}')
  expect(screen.getByText('Second point')).toBeTruthy()
  await user.keyboard('{PageUp}')
  expect(screen.queryByText('Second point')).toBeNull()
  expect(screen.getByText('First point')).toBeTruthy()
  await user.keyboard('{Home}')
  expect(button('Back').disabled).toBe(true)
})

test('pausing autoplay cancels the next reveal and playback stops at the last slide', () => {
  vi.useFakeTimers()
  render(<FramePresentation {...presentation()} />)
  const tick = () => act(() => { vi.advanceTimersByTime(5000) })
  fireEvent.click(button('Start autoplay'))
  tick()
  expect(screen.getByText('First point')).toBeTruthy()
  fireEvent.click(button('Pause autoplay'))
  tick()
  expect(screen.queryByText('Second point')).toBeNull()
  fireEvent.click(button('Start autoplay'))
  tick()
  expect(screen.getByText('Second point')).toBeTruthy()
  tick()
  tick()
  expect(status()).toBe('Closing, slide 2 of 2')
  expect(button('Start autoplay').disabled).toBe(false)
})

test('following locks navigation until the presenter leaves and does not resume on reconnect', async () => {
  const user = userEvent.setup()
  const host = { session: 'host', name: 'Sam', presentation: { frame: 'first', step: 2, admission: true } }
  const props = { ...presentation([host]), initialFollow: host.session }
  const view = render(<FramePresentation {...props} />)
  expect(props.onJoin).toHaveBeenLastCalledWith(host.session)
  expect(screen.getByText('Waiting for admission')).toBeTruthy()
  expect(screen.queryByText('First point')).toBeNull()
  expect(button('Next').disabled).toBe(true)
  const admitted = { ...host, presentation: { ...host.presentation, admitted: [props.presenceId] } }
  view.rerender(<FramePresentation {...props} participants={[admitted]} />)
  expect(screen.getByText('First point')).toBeTruthy()
  await user.keyboard('{End}')
  expect(status()).toBe('Opening, slide 1 of 2, reveal 1 of 2')
  view.rerender(<FramePresentation {...props} participants={[]} />)
  expect(props.onJoin).toHaveBeenLastCalledWith(undefined)
  await user.click(button('Next'))
  expect(screen.getByText('Second point')).toBeTruthy()
  view.rerender(<FramePresentation {...props} participants={[admitted]} />)
  expect(screen.getByText('Second point')).toBeTruthy()
  expect(button('Next').disabled).toBe(false)
})

test('losing editor access stops broadcasting and removes live controls', async () => {
  const user = userEvent.setup()
  const props = presentation()
  const view = render(<FramePresentation {...props} board={{ ...board, role: 'editor' }} />)
  await user.click(screen.getByText('More'))
  await user.click(button('Start live presentation'))
  await user.click(button('Next'))
  expect(props.onPlayback).toHaveBeenLastCalledWith(expect.objectContaining({ frame: 'first', step: 2 }))
  view.rerender(<FramePresentation {...props} />)
  expect(screen.queryByRole('button', { name: 'End live presentation' })).toBeNull()
  expect(props.onPlayback).toHaveBeenLastCalledWith(undefined)
  await user.click(button('Next'))
  expect(screen.getByText('Second point')).toBeTruthy()
  expect(props.onPlayback).toHaveBeenLastCalledWith(undefined)
})

test('private notes retain editing shortcuts and stay with their slide and canvas across sessions', async () => {
  const user = userEvent.setup()
  const props = presentation()
  const editor: Board = { ...board, role: 'editor' }
  const notes = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Private notes' })
  const first = render(<FramePresentation {...props} board={editor} />)
  await user.click(button('Presenter notes'))
  await user.type(notes(), 'Plan B{Home}{ArrowRight}')
  expect(status()).toBe('Opening, slide 1 of 2, reveal 0 of 2')
  expect(props.onUpdate).not.toHaveBeenCalled()
  await user.selectOptions(screen.getByRole('combobox', { name: 'Jump to slide' }), 'last')
  expect(notes().value).toBe('')
  first.unmount()

  const other = render(<FramePresentation {...props} board={{ ...editor, id: 'other' }} />)
  await user.click(button('Presenter notes'))
  expect(notes().value).toBe('')
  other.unmount()

  render(<FramePresentation {...props} board={editor} />)
  await user.click(button('Presenter notes'))
  expect(notes().value).toBe('Plan B')
})
