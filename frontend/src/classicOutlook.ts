import { apiFetch, apiUrl, browserAbsoluteApiUrl } from './api'

/** A signed, file-scoped handoff to the per-user Windows helper, never a shell command. */
export function classicOutlookUri(downloadUrl: string): string {
  const url = new URL(downloadUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('Opening in classic Outlook requires an HTTPS Canary address.')
  }
  return `canary-outlook://open/?url=${encodeURIComponent(url.href)}`
}

export async function openSavedEmailInClassicOutlook(caseId: string, fileId: string, token: string): Promise<void> {
  if (!/Windows/i.test(navigator.userAgent)) {
    throw new Error('Classic Outlook opening requires Windows and the Canary Outlook helper. You can still read this email here or download it.')
  }
  const result = await apiFetch<{ token: string }>(`/cases/${caseId}/files/${fileId}/eml-open-token`, {
    method: 'POST', token,
  })
  const downloadUrl = browserAbsoluteApiUrl(apiUrl(`/cases/${caseId}/files/${fileId}/eml-open?token=${encodeURIComponent(result.token)}`))
  const link = document.createElement('a')
  link.href = classicOutlookUri(downloadUrl)
  link.rel = 'noopener'
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
}
