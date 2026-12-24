// @vitest-environment jsdom
import { Menu } from '@base-ui/react/menu'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Plus } from 'lucide-react'
import { createRef } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { Button, buttonClass, IconButton, Select, TextField } from '../src/ui/controls'
import { MenuItem, MenuPopup } from '../src/ui/menu'

afterEach(cleanup)

test('icon actions keep their accessible name and never submit a surrounding form by default', async () => {
  const user = userEvent.setup()
  const add = vi.fn()
  const submit = vi.fn()
  const ref = createRef<HTMLButtonElement>()
  render(<form onSubmit={event => { event.preventDefault(); submit() }}>
    <IconButton ref={ref} icon={Plus} label="Add page" tooltip="Add" onClick={add} />
    <Button variant="primary" size="form" type="submit">Save</Button>
  </form>)

  const button = screen.getByRole('button', { name: 'Add page' })
  expect(button).toBe(ref.current)
  expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  await user.tab()
  await user.keyboard('{Enter}')
  expect(add).toHaveBeenCalledOnce()
  expect(submit).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(submit).toHaveBeenCalledOnce()
})

test('a disabled action can retain keyboard focus while a request runs', async () => {
  const user = userEvent.setup()
  const save = vi.fn()
  render(<Button disabled focusableWhenDisabled aria-busy="true" onClick={save}>Saving</Button>)
  const button = screen.getByRole('button', { name: 'Saving' })
  await user.tab()
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute('aria-disabled')).toBe('true')
  await user.keyboard('{Enter}')
  await user.click(button)
  expect(save).not.toHaveBeenCalled()
})

test('labeled fields forward refs and include edited values in native form data', async () => {
  const user = userEvent.setup()
  const title = createRef<HTMLInputElement>()
  const access = createRef<HTMLSelectElement>()
  render(<form aria-label="Create">
    <label htmlFor="title">Title</label>
    <TextField id="title" name="title" ref={title} />
    <label htmlFor="access">Access</label>
    <Select id="access" name="access" ref={access}>
      <option value="private">Private</option>
      <option value="shared">Shared</option>
    </Select>
  </form>)
  const input = screen.getByRole('textbox', { name: 'Title' })
  const select = screen.getByRole('combobox', { name: 'Access' })
  expect(title.current).toBe(input)
  expect(access.current).toBe(select)
  await user.type(input, 'Roadmap')
  await user.selectOptions(select, 'shared')
  const form = screen.getByRole<HTMLFormElement>('form', { name: 'Create' })
  expect(Object.fromEntries(new FormData(form))).toEqual({ title: 'Roadmap', access: 'shared' })
})

test('menu actions preserve keyboard selection and close behavior', async () => {
  const user = userEvent.setup()
  const choose = vi.fn()
  render(<Menu.Root>
    <Menu.Trigger className={buttonClass}>Options</Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner>
        <MenuPopup>
          <MenuItem closeOnClick={false} onClick={choose}>Copy</MenuItem>
          <MenuItem>Done</MenuItem>
        </MenuPopup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>)
  await user.tab()
  await user.keyboard('{ArrowDown}')
  const copy = await screen.findByRole('menuitem', { name: 'Copy' })
  expect(document.activeElement).toBe(copy)
  await user.keyboard('{Enter}')
  expect(choose).toHaveBeenCalledOnce()
  expect(screen.getByRole('menu')).toBeTruthy()
  await user.keyboard('{ArrowDown}{Enter}')
  expect(screen.queryByRole('menu')).toBeNull()
})
