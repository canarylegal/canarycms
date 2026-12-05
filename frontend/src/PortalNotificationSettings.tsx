import { useEffect, useState } from 'react'
import { portalRequestError } from './portal/sessionErrors'
import type { ContactPortalNotificationPrefsOut } from './types'
import { apiUrl, applyAuthHeaders, formatApiErrorDetail } from './api'

type Prefs = ContactPortalNotificationPrefsOut
type PrefKey = keyof Prefs

async function portalFetch<T>(path: string, portalToken: string, json?: unknown): Promise<T> {
  const headers = new Headers()
  applyAuthHeaders(headers, portalToken)
  if (json !== undefined) headers.set('Content-Type', 'application/json')
  const res = await fetch(apiUrl(path), {
    method: json === undefined ? 'GET' : 'PATCH',
    headers,
    body: json === undefined ? undefined : JSON.stringify(json),
  })
  const body = await res.text()
  let parsed: unknown = null
  if (body) {
    try { parsed = JSON.parse(body) } catch { parsed = body }
  }
  if (!res.ok) throw portalRequestError(res.status, formatApiErrorDetail(parsed, res.statusText, apiUrl(path)), portalToken)
  return parsed as T
}

const options: { key: PrefKey; label: string }[] = [
  { key: 'notify_files_added', label: 'Email me when files are added to a shared folder' },
  { key: 'notify_folder_shared', label: 'Email me when a folder is shared with me' },
]

export function PortalNotificationSettings({
  portalToken, previewMode = false, isSessionCurrent, onBack,
}: {
  portalToken: string
  previewMode?: boolean
  isSessionCurrent: () => boolean
  onBack: () => void
}) {
  const [prefs, setPrefs] = useState<Prefs | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState<PrefKey | null>(null)

  useEffect(() => {
    let active = true
    void portalFetch<Prefs>('/portal/notification-settings', portalToken)
      .then((next) => { if (active && isSessionCurrent()) setPrefs(next) })
      .catch((e: Error) => { if (active && isSessionCurrent()) setErr(e.message) })
    return () => { active = false }
  }, [isSessionCurrent, portalToken])

  async function update(key: PrefKey, value: boolean) {
    if (previewMode || !prefs || saving) return
    setSaving(key)
    setErr(null)
    try {
      const next = await portalFetch<Prefs>('/portal/notification-settings', portalToken, { [key]: value })
      if (isSessionCurrent()) setPrefs(next)
    } catch (e: unknown) {
      if (isSessionCurrent()) setErr(e instanceof Error ? e.message : 'Could not save email settings')
    } finally {
      if (isSessionCurrent()) setSaving(null)
    }
  }

  return (
    <div className="portalPage">
      <header className="portalPageHeader">
        <button type="button" className="btn portalBackBtn" onClick={onBack}>← All matters</button>
        <h2 className="portalPageTitle">Notification settings</h2>
      </header>
      <section className="card portalSettingsCard">
        <p>Choose which sharing emails you receive. Requests to sign, complete a form, or review a quote are always sent.</p>
        {previewMode ? <p className="notice" role="status">Staff preview - these settings cannot be changed.</p> : null}
        {err ? <p className="error" role="alert">{err}</p> : null}
        {prefs ? options.map((option) => (
          <label key={option.key} className="portalSignCheck">
            <input
              type="checkbox"
              checked={prefs[option.key]}
              disabled={previewMode || saving !== null}
              onChange={(e) => void update(option.key, e.target.checked)}
            />
            <span>{option.label}</span>
          </label>
        )) : err ? null : <p role="status">Loading email settings…</p>}
      </section>
    </div>
  )
}
