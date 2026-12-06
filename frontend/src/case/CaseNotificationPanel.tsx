import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../api'
import { CaseDocPanelChrome, CaseDocPanelScroll } from './caseDetailChrome'

type MenuSettings = {
  key: string
  label: string
  summary: string
  owner_help: string
  notify_fee_earner: boolean
  notify_support: boolean
  notify_process_owner: boolean
}

type Props = {
  caseId: string
  token: string
  busy: boolean
  backToDocuments: () => void
}

export function CaseNotificationPanel({ caseId, token, busy, backToDocuments }: Props) {
  const [menus, setMenus] = useState<MenuSettings[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    setErr(null)
    const out = await apiFetch<{ menus: MenuSettings[] }>(`/cases/${caseId}/notifications`, { token })
    setMenus(out.menus ?? [])
  }, [caseId, token])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void load()
      .catch((e: unknown) => {
        if (!cancelled) setErr((e as { message?: string }).message ?? 'Could not load notification settings')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [load])

  function patchMenu(key: string, patch: Partial<MenuSettings>) {
    setMenus((current) => current.map((menu) => (menu.key === key ? { ...menu, ...patch } : menu)))
    setNotice(null)
  }

  async function save() {
    setSaving(true)
    setErr(null)
    setNotice(null)
    try {
      const out = await apiFetch<{ menus: MenuSettings[] }>(`/cases/${caseId}/notifications`, {
        token,
        method: 'PUT',
        json: {
          menus: menus.map((menu) => ({
            key: menu.key,
            notify_fee_earner: menu.notify_fee_earner,
            notify_support: menu.notify_support,
            notify_process_owner: menu.notify_process_owner,
          })),
        },
      })
      setMenus(out.menus ?? [])
      setNotice('Notification settings saved.')
    } catch (e: unknown) {
      setErr((e as { message?: string }).message ?? 'Could not save notification settings')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="caseDocPanelInset caseDocPanelHost stack">
      <CaseDocPanelChrome title="Notifications" onClose={backToDocuments} closeDisabled={busy || saving} />
      <CaseDocPanelScroll>
        <div className="card caseDocEditEmbed stack" style={{ gap: 16 }}>
          <p className="muted" style={{ margin: 0 }}>
            Choose who is told about each part of this file. Each person still chooses whether that reaches them by
            e-mail, in the app, or both, from User settings.
          </p>
          {loading ? <div className="muted">Loading…</div> : null}
          {err ? <div className="error">{err}</div> : null}
          {menus.map((menu) => (
            <section key={menu.key} className="stack" style={{ gap: 8 }}>
              <h3 style={{ margin: 0 }}>{menu.label}</h3>
              <p className="muted" style={{ margin: 0 }}>{menu.summary}</p>
              <label className="row" style={{ gap: 8, alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={menu.notify_fee_earner}
                  onChange={(e) => patchMenu(menu.key, { notify_fee_earner: e.target.checked })}
                />
                Fee earner
              </label>
              <label className="row" style={{ gap: 8, alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={menu.notify_support}
                  onChange={(e) => patchMenu(menu.key, { notify_support: e.target.checked })}
                />
                Support (all)
              </label>
              <label className="stack" style={{ gap: 4 }}>
                <span className="row" style={{ gap: 8, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={menu.notify_process_owner}
                    onChange={(e) => patchMenu(menu.key, { notify_process_owner: e.target.checked })}
                  />
                  Process owner
                </span>
                <span className="muted" style={{ marginLeft: 24 }}>
                  The team member who commenced the original process. {menu.owner_help}
                </span>
              </label>
            </section>
          ))}
          {notice ? <div className="notice">{notice}</div> : null}
          <button type="button" className="btn primary" disabled={loading || saving || menus.length === 0} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </CaseDocPanelScroll>
    </div>
  )
}
