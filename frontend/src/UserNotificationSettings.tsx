import { useState } from 'react'
import { apiFetch } from './api'
import type { UserPublic } from './types'

type Channel = 'email' | 'in_app' | 'both'

const OPTIONS: { value: Channel; label: string; detail: string }[] = [
  { value: 'both', label: 'E-mail and in-app', detail: 'Receive both an e-mail and a notification in Canary.' },
  { value: 'email', label: 'E-mail only', detail: 'Receive an e-mail. Nothing is added to the in-app list.' },
  { value: 'in_app', label: 'In-app only', detail: 'Show it in Canary. No e-mail is sent.' },
]

export function UserNotificationSettings({
  token,
  channel,
  onSaved,
}: {
  token: string
  channel: Channel
  onSaved: (user: UserPublic) => void
}) {
  const [value, setValue] = useState<Channel>(channel)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function save(next: Channel) {
    setValue(next)
    setBusy(true)
    setErr(null)
    setNotice(null)
    try {
      const user = await apiFetch<UserPublic>('/users/me/notification-channel', {
        token,
        method: 'PUT',
        json: { notification_channel: next },
      })
      onSaved(user)
      setNotice('Notification preference saved.')
    } catch (e: unknown) {
      setValue(channel)
      setErr((e as { message?: string }).message ?? 'Could not save notification preference')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card" style={{ padding: 16 }}>
      <h3 className="mutedFlush">How you are notified</h3>
      <p className="muted mutedFlush">
        This applies to every notification you are included on. Who is included on a file is set by that file’s fee
        earner under Notifications.
      </p>
      <p className="muted mutedFlush" style={{ marginTop: 8 }}>
        These settings may not apply to third-party integrations.
      </p>
      <div className="stack" style={{ gap: 10, marginTop: 12 }}>
        {OPTIONS.map((option) => (
          <label key={option.value} className="stack" style={{ gap: 2 }}>
            <span className="row" style={{ gap: 8, alignItems: 'center' }}>
              <input
                type="radio"
                name="notification-channel"
                checked={value === option.value}
                disabled={busy}
                onChange={() => void save(option.value)}
              />
              {option.label}
            </span>
            <span className="muted" style={{ marginLeft: 24 }}>{option.detail}</span>
          </label>
        ))}
      </div>
      {err ? <div className="error" style={{ marginTop: 12 }}>{err}</div> : null}
      {notice ? <div className="notice" style={{ marginTop: 12 }}>{notice}</div> : null}
    </section>
  )
}
