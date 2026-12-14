import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch } from './api'
import { classicOutlookUri, openSavedEmailInClassicOutlook } from './classicOutlook'
vi.mock('./api', () => ({ apiFetch: vi.fn(), apiUrl: (p: string) => '/api' + p,
  browserAbsoluteApiUrl: (p: string) => 'https://demo.example.test' + p }))
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })
it('encodes a scoped download URL as data in a native link', () => {
  const url = 'https://demo.example.test/api/cases/c/files/f/eml-open?token=a.b.c'
  expect(classicOutlookUri(url)).toBe('canary-outlook://open/?url=' + encodeURIComponent(url))
})
it.each(['http://demo.example.test/file', 'file:///C:/mail.eml', 'https://user:password@demo.example.test/file', 'https://demo.example.test/file#fragment'])('rejects unsafe download URL %s', url => {
  expect(() => classicOutlookUri(url)).toThrow()
})
it('launches the native helper without a browser download or Thunderbird queue', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
  vi.mocked(apiFetch).mockResolvedValue({ token: 'scoped.file.token' })
  let clicked: HTMLAnchorElement | undefined
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked = this })
  await openSavedEmailInClassicOutlook('case', 'file', 'session')
  expect(apiFetch).toHaveBeenCalledExactlyOnceWith('/cases/case/files/file/eml-open-token', { method: 'POST', token: 'session' })
  expect(clicked?.href).toBe(classicOutlookUri('https://demo.example.test/api/cases/case/files/file/eml-open?token=scoped.file.token'))
  expect(clicked?.hasAttribute('download')).toBe(false)
  expect(clicked?.isConnected).toBe(false)
})
it('explains the platform requirement without creating a token on Linux', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)')
  await expect(openSavedEmailInClassicOutlook('case', 'file', 'session')).rejects.toThrow('requires Windows')
  expect(apiFetch).not.toHaveBeenCalled()
})
it('does not launch when permission to the saved file is denied', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0')
  vi.mocked(apiFetch).mockRejectedValue(new Error('Access denied'))
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click')
  await expect(openSavedEmailInClassicOutlook('case', 'file', 'session')).rejects.toThrow('Access denied')
  expect(click).not.toHaveBeenCalled()
})
