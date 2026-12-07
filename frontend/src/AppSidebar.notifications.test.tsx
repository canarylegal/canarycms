import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { AppSidebar } from './AppSidebar'
import { DialogProvider } from './DialogProvider'
import { NotificationsProvider, useNotifications } from './NotificationsProvider'

vi.mock('./useDocumentLockRequests', () => ({
  answerDocumentLockRequest: vi.fn(),
}))

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function PushNote({ message, lockRequestId }: { message: string; lockRequestId?: string }) {
  const { push } = useNotifications()
  return (
    <button type="button" onClick={() => push(message, { lockRequestId })}>
      Push {message}
    </button>
  )
}

function renderSidebar() {
  return render(
    <DialogProvider>
      <NotificationsProvider>
        <PushNote message="Quote converted to Active." />
        <PushNote message="Release the lock on Letter.docx" lockRequestId="req-1" />
        <PushNote
          message="UX Desk asked you to release the lock on Unread note 01.docx."
          lockRequestId="req-note"
        />
        <AppSidebar
          view="main-menu"
          goMainMenu={vi.fn()}
          onQuotes={vi.fn()}
          onCalendar={vi.fn()}
          onTasks={vi.fn()}
          onContacts={vi.fn()}
          onAccounts={vi.fn()}
          onReports={vi.fn()}
          onUserSettings={vi.fn()}
          onAdminConsole={vi.fn()}
          canAccessAccounts={false}
          canAdminConsole={false}
          onLogout={vi.fn()}
        />
      </NotificationsProvider>
    </DialogProvider>,
  )
}

function openNotifications() {
  fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }))
}

it('keeps the unread count on the Canary icon and opens unread notes at the bottom right', async () => {
  const css = readFileSync('src/index.css', 'utf8')
  expect(css).toMatch(/\.appSidebarNotifyPanel\s*\{[^}]*z-index:\s*900;[^}]*right:\s*16px;[^}]*bottom:\s*16px;/s)
  expect(css).toMatch(/\.appSidebarNotifyItem--unread\s*\{[^}]*background:\s*var\(--panel,\s*#fff\);[^}]*border-left:\s*3px solid #c2410c;/s)

  renderSidebar()
  fireEvent.click(screen.getByRole('button', { name: 'Push Quote converted to Active.' }))
  fireEvent.click(screen.getByRole('button', { name: 'Push Release the lock on Letter.docx' }))

  expect(screen.getByRole('button', { name: 'Notifications, 2 unread' })).toBeInTheDocument()
  const panel = document.getElementById('app-sidebar-notify-panel')
  expect(panel).not.toBeNull()
  expect(panel?.parentElement).toBe(document.body)
  expect(panel).toHaveTextContent('Quote converted to Active.')
  expect(panel).toHaveTextContent('Release the lock on Letter.docx')
  expect(panel).toHaveTextContent('Release lock')
  expect(screen.queryByText('No unread notifications.')).not.toBeInTheDocument()

  const quote = screen.getByText('Quote converted to Active.').closest('li')
  expect(quote).not.toBeNull()
  fireEvent.click(within(quote as HTMLElement).getByRole('button', { name: 'Minimise' }))
  expect(quote).toHaveClass('appSidebarNotifyItem--leaving')
  await waitFor(() => {
    expect(panel).not.toHaveTextContent('Quote converted to Active.')
  })
  expect(panel).toHaveTextContent('Release the lock on Letter.docx')
  expect(screen.getByRole('button', { name: 'Notifications, 2 unread' })).toBeInTheDocument()

  const lock = screen.getByText('Release the lock on Letter.docx').closest('li')
  expect(lock).not.toBeNull()
  fireEvent.click(within(lock as HTMLElement).getByRole('button', { name: 'Close' }))
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Notifications, 1 unread' })).toBeInTheDocument()
    expect(document.getElementById('app-sidebar-notify-panel')).toBeNull()
  })

  openNotifications()
  expect(document.getElementById('app-sidebar-notify-panel')).toHaveTextContent('Quote converted to Active.')
  expect(document.getElementById('app-sidebar-notify-panel')).not.toHaveTextContent('Release the lock on Letter.docx')

  fireEvent.click(screen.getByRole('button', { name: 'Full history' }))
  const history = document.getElementById('app-sidebar-notify-panel')
  expect(history).toHaveTextContent('Quote converted to Active.')
  expect(history).toHaveTextContent('Release the lock on Letter.docx')
  expect(history).toHaveTextContent('Release lock')
  expect(history).toHaveTextContent('Keep lock')
})

it('opens full history when nothing is unread, and the cog stores the automatic display choice', async () => {
  renderSidebar()
  openNotifications()
  expect(screen.getByText('No unread notifications.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Full history' }))
  expect(screen.getByText('No notifications yet.')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Notification settings' }))
  const choice = screen.getByRole('checkbox', { name: 'Automatically display new notifications' })
  expect(choice).toBeChecked()
  fireEvent.click(choice)
  expect(localStorage.getItem('canary-notify-auto-display')).toBe('0')

  fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
  await waitFor(() => {
    expect(document.getElementById('app-sidebar-notify-panel')).toBeNull()
  })
  fireEvent.click(screen.getByRole('button', { name: 'Push Quote converted to Active.' }))
  expect(document.getElementById('app-sidebar-notify-panel')).toBeNull()
  expect(screen.getByRole('button', { name: 'Notifications, 1 unread' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Push Release the lock on Letter.docx' }))
  expect(document.getElementById('app-sidebar-notify-panel')).toHaveTextContent('Release the lock on Letter.docx')
  expect(screen.getByRole('button', { name: 'Notifications, 2 unread' })).toBeInTheDocument()
})

it('tabs into the panel from the Canary button and returns focus there on Escape', async () => {
  const user = userEvent.setup()
  renderSidebar()
  const opener = screen.getByRole('button', { name: 'Notifications' })
  expect(opener).toHaveTextContent('Canary')
  await user.click(opener)
  await user.tab()
  const panel = document.getElementById('app-sidebar-notify-panel')
  expect(panel?.contains(document.activeElement)).toBe(true)

  await user.keyboard('{Escape}')
  expect(document.activeElement).toBe(opener)
  await waitFor(() => {
    expect(document.getElementById('app-sidebar-notify-panel')).toBeNull()
  })
  expect(document.activeElement).toBe(opener)
})

it('shows the real unread count and leads a lock request with the filename', () => {
  renderSidebar()
  for (let i = 0; i < 12; i += 1) {
    fireEvent.click(screen.getByRole('button', { name: 'Push Quote converted to Active.' }))
  }
  const badge = document.querySelector('.appSidebarNotifyBadge')
  expect(badge).toHaveTextContent('12')
  expect(badge).not.toHaveTextContent('9+')

  fireEvent.click(
    screen.getByRole('button', { name: 'Push UX Desk asked you to release the lock on Unread note 01.docx.' }),
  )
  const panel = document.getElementById('app-sidebar-notify-panel')
  expect(panel).toHaveTextContent('Unread note 01.docx')
  expect(panel).toHaveTextContent('UX Desk asked you to release the lock.')
  expect(panel?.textContent).not.toContain('lock on Unread note 01.docx')
  expect(document.querySelector('.appSidebarNotifyBadge')).toHaveTextContent('13')
})
