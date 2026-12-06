import { StrictMode } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Callback from './MailPluginConnectCallbackPage'
beforeEach(() => { vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('finishes Thunderbird authorisation without opening Thunderbird', () => {
  window.history.replaceState(null, '', '/connect/mail-plugin/callback#' + new URLSearchParams({client:'thunderbird',state:'s'.repeat(32),code:'a'.repeat(43)}))
  render(<Callback />)
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
  expect(window.location.hash).toBe('')
  expect(window.location.search).toBe('')
  expect(screen.queryByRole('link', {name:'Open Thunderbird'})).toBeNull()
  expect(screen.getByText('Thunderbird connected')).toBeTruthy()
  expect(screen.getByText('Authorization succeeded. You can close this tab.')).toBeTruthy()
})
it('rejects a missing code instead of claiming success', () => {
  window.history.replaceState(null, '', '/connect/mail-plugin/callback?client=thunderbird&state=synthetic')
  render(<Callback />)
  expect(screen.getByText('Connection failed')).toBeTruthy()
  expect(screen.queryByRole('link')).toBeNull()
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
})

it('clears the code from history once under StrictMode', () => {
  window.history.replaceState(null, '', '/connect/mail-plugin/callback#' + new URLSearchParams({client:'thunderbird',state:'s'.repeat(32),code:'a'.repeat(43)}))
  render(<StrictMode><Callback /></StrictMode>)
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
  expect(window.location.hash).toBe('')
  expect(screen.queryByRole('link', {name:'Open Thunderbird'})).toBeNull()
  expect(screen.getByText('Thunderbird connected')).toBeTruthy()
})
it('does not launch Thunderbird for an invalid callback or Outlook', () => {
  window.history.replaceState(null, '', '/connect/mail-plugin/callback?client=thunderbird&state=synthetic')
  const view = render(<Callback />)
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
  view.unmount()
  window.history.replaceState(null, '', '/connect/mail-plugin/callback?client=outlook&state=synthetic')
  render(<Callback />)
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
  expect(screen.queryByRole('link', {name:'Open Thunderbird'})).toBeNull()
})
