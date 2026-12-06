import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Page from './MailPluginConnectPage'
import { apiFetch } from './api'
import { startAuthentication } from '@simplewebauthn/browser'
vi.mock('./api', () => ({ apiFetch: vi.fn(), COOKIE_SESSION_TOKEN: 'cookie' }))
vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: vi.fn() }))
vi.mock('./AppLogo', () => ({ AppLogo: () => null }))
afterEach(() => { cleanup(); vi.resetAllMocks() })
it.each(['outlook', 'thunderbird'])('verifies an existing password session before authorizing %s', async (client) => {
  window.history.replaceState(null, '', '/connect/mail-plugin?' + new URLSearchParams({ client, state: 's'.repeat(32), redirect_uri: 'https://canary.test/callback' }))
  let verified = false
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path === '/auth/me') return { email: 'staff@example.test', session_second_factor_verified: verified } as never
    if (path === '/auth/webauthn/login/finish') verified = true
    return {} as never
  })
  vi.mocked(startAuthentication).mockResolvedValue({ id: 'synthetic' } as never)
  render(<Page />)
  fireEvent.click(await screen.findByRole('button', { name: 'Verify with passkey' }))
  expect(await screen.findByRole('button', { name: 'Authorise ' + (client === 'outlook' ? 'Outlook' : 'Thunderbird') })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Verify with passkey' })).toBeNull()
  expect(apiFetch).not.toHaveBeenCalledWith('/auth/plugin/authorize', expect.anything())
})
it('authorises Thunderbird without asking the browser to open it', async () => {
  window.history.replaceState(null, '', '/connect/mail-plugin?' + new URLSearchParams({ client: 'thunderbird', state: 's'.repeat(32), redirect_uri: 'https://canary.test/connect/mail-plugin/callback' }))
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path === '/auth/me') return { email: 'staff@example.test', display_name: 'Staff', session_second_factor_verified: true } as never
    if (path === '/auth/plugin/authorize') return { code: 'a'.repeat(43) } as never
    return {} as never
  })
  const clicks: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicks.push(this.href)
  })
  render(<Page />)
  fireEvent.click(await screen.findByRole('button', { name: 'Authorise Thunderbird' }))
  expect(await screen.findByText('Thunderbird is connected. You can close this tab.')).toBeTruthy()
  expect(screen.queryByText(/Allow Thunderbird to access Canary/)).toBeNull()
  expect(screen.queryByRole('link', { name: 'Open Thunderbird' })).toBeNull()
  expect(clicks).toEqual([])
  expect(screen.queryByRole('button', { name: 'Authorise Thunderbird' })).toBeNull()
})
it.each(['outlook', 'thunderbird'])('allows the policy-satisfied password session for %s without passkey setup', async (client) => {
  window.history.replaceState(null, '', '/connect/mail-plugin?' + new URLSearchParams({ client, state: 's'.repeat(32), redirect_uri: 'https://canary.test/callback' }))
  vi.mocked(apiFetch).mockResolvedValue({ email: 'staff@example.test', is_2fa_enabled: false, passkey_count: 0, session_second_factor_verified: true } as never)
  render(<Page />)
  expect(await screen.findByRole('button', { name: 'Authorise ' + (client === 'outlook' ? 'Outlook' : 'Thunderbird') })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Verify with passkey' })).toBeNull()
  expect(startAuthentication).not.toHaveBeenCalled()
})
