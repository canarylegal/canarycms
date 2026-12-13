import { expect, test } from '@playwright/test'
import { login } from './core-helpers'

// Browser service fixtures; backend tests separately exercise real package loading,
// authorization and captured SMTP delivery. No external messages are sent.
const configured = {
  state: 'available', provider: 'Example Partner', revision: 'a'.repeat(64),
  contact: { email: 'help@example.com', url: 'https://help.example.com' },
  actions: [
    { id: 'ticket', label: 'Ask our support team', type: 'email', category: 'support', recipient: 'help@example.com' },
    { id: 'bug', label: 'Report a bug', type: 'email', category: 'bug', recipient: 'bugs@example.com' },
    { id: 'helpdesk', label: 'Open helpdesk', type: 'link', category: 'support', url: 'https://help.example.com/tickets' },
  ],
}

test('firm Support menu sends the reviewed action and preserves drafts on failure', async ({ page }) => {
  await page.route('**/api/support/config', route => route.fulfill({ json: configured }))
  let ticket: Record<string, unknown> | null = null
  let fail = true
  await page.route('**/api/support/ticket', route => {
    ticket = route.request().postDataJSON()
    return route.fulfill(fail ? { status: 409, json: { detail: 'Support options changed. Close and reopen Support before sending.' } } : { json: { ok: true } })
  })
  await login(page)
  await page.getByRole('button', { name: 'Support', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Support options' })).toContainText('Example Partner')
  await expect(page.getByRole('link', { name: 'Open helpdesk ↗' })).toHaveAttribute('href', 'https://help.example.com/tickets')
  await page.screenshot({ path: test.info().outputPath('firm-support-menu.png') })
  await page.getByRole('button', { name: 'Report a bug', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Example Partner (bugs@example.com)')
  await page.getByLabel('Subject', { exact: true }).fill('Synthetic browser ticket')
  await page.getByLabel('Details', { exact: true }).fill('Captured locally; never delivered.')
  await page.getByRole('button', { name: 'Send bug report' }).click()
  await expect(page.getByRole('alert')).toContainText('Support options changed')
  await expect(page.getByRole('alert')).toBeInViewport()
  await expect(page.getByLabel('Subject', { exact: true })).toHaveValue('Synthetic browser ticket')
  expect(ticket).toMatchObject({ action_id: 'bug', revision: configured.revision })
  expect(ticket).not.toHaveProperty('recipient')
  await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeInViewport()
  await expect(page.getByRole('button', { name: 'Send bug report' })).toBeInViewport()
  await page.screenshot({ path: test.info().outputPath('firm-support-draft.png') })
  fail = false
  await page.getByRole('button', { name: 'Send bug report' }).click()
  await expect(page.getByText('Your message has been sent to Example Partner.')).toBeVisible()
})

test('unavailable package offers contacts only and unconfigured package hides Support', async ({ page }) => {
  let state = 'unavailable'
  await page.route('**/api/support/config', route => route.fulfill({ json: {
    ...configured, state, actions: [], revision: '', message: 'Support options are temporarily unavailable. Contact your provider directly.',
  } }))
  await login(page)
  await page.getByRole('button', { name: 'Support', exact: true }).click()
  await expect(page.getByRole('link', { name: 'help@example.com' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Report a bug' })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('firm-support-fallback.png') })
  state = 'unconfigured'
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Support', exact: true })).toHaveCount(0)
})

test('renders Support from the actual mounted firm package', async ({ page }) => {
  await login(page)
  const response = await page.request.get('/api/support/config')
  expect(response.status()).toBe(200)
  const config = await response.json()
  expect(config.state).toBe('available')
  expect(config.provider).toBe('Example Partner')
  expect(config.revision).toMatch(/^[a-f0-9]{64}$/)
  await page.getByRole('button', { name: 'Support', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Support options' })).toContainText('Example Partner')
  await expect(page.getByRole('link', { name: 'Helpdesk ↗' })).toHaveAttribute('href', 'https://help.example.com/tickets')
  await page.getByRole('button', { name: 'Ask for help', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Example Partner (help@example.com)')
  await page.getByLabel('Subject', { exact: true }).fill('Unsent browser verification')
  await page.screenshot({ path: test.info().outputPath('firm-support-real-package.png') })
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
