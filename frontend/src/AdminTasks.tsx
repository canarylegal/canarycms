import { useEffect, useState } from 'react'
import { apiFetch } from './api'
import { useDialogs } from './DialogProvider'
import type { ApiError } from './api'
import type { MatterSubTypeStandardTaskOut } from './types'

interface Props {
  token: string
  subTypeId: string
  subTypeName: string
}

export function AdminTasks({ token, subTypeId, subTypeName }: Props) {
  const { askConfirm } = useDialogs()
  const [templates, setTemplates] = useState<MatterSubTypeStandardTaskOut[]>([])
  const [newTitle, setNewTitle] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function loadTemplates(subId: string) {
    setErr(null)
    try {
      const data = await apiFetch<MatterSubTypeStandardTaskOut[]>(
        `/admin/standard-tasks/by-sub-type/${subId}`,
        { token },
      )
      setTemplates(Array.isArray(data) ? data : [])
    } catch (e) {
      setErr((e as ApiError).message ?? 'Failed to load standard tasks')
      setTemplates([])
    }
  }

  useEffect(() => {
    setTemplates([])
    setNewTitle('')
    void loadTemplates(subTypeId)
  }, [subTypeId, token])

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ fontWeight: 600 }}>
          Standard tasks - <span style={{ fontWeight: 400 }}>{subTypeName}</span>
        </div>
        <button type="button" className="btn" style={{ padding: '3px 8px', fontSize: '0.82em' }} disabled={busy} onClick={() => void loadTemplates(subTypeId)}>
          Refresh
        </button>
      </div>
      <div className="muted" style={{ fontSize: '0.9em' }}>
        Titles offered when a user creates a task on a case of this sub-type.
      </div>
      {err ? <div className="error">{err}</div> : null}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          placeholder="New standard task title…"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          style={{ flex: '1 1 220px', minWidth: 160 }}
        />
        <button
          type="button"
          className="btn primary"
          disabled={busy || !newTitle.trim()}
          onClick={async () => {
            setBusy(true)
            setErr(null)
            try {
              await apiFetch<MatterSubTypeStandardTaskOut>('/admin/standard-tasks', {
                token,
                method: 'POST',
                json: {
                  matter_sub_type_id: subTypeId,
                  title: newTitle.trim(),
                  sort_order: templates.length,
                },
              })
              setNewTitle('')
              await loadTemplates(subTypeId)
            } catch (e) {
              setErr((e as ApiError).message ?? 'Failed to add')
            } finally {
              setBusy(false)
            }
          }}
        >
          Add
        </button>
      </div>
      <div className="list">
        {templates.map((t) => (
          <div key={t.id} className="listCard row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            {t.is_system ? (
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{t.title}</div>
                <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                  Built-in - applies to all matter types and sub-types; cannot be edited or removed.
                </div>
              </div>
            ) : (
              <>
                <input
                  defaultValue={t.title}
                  key={t.id + t.updated_at}
                  disabled={busy}
                  style={{ flex: 1, minWidth: 0 }}
                  onBlur={async (e) => {
                    const v = e.target.value.trim()
                    if (!v || v === t.title) return
                    setBusy(true)
                    setErr(null)
                    try {
                      await apiFetch(`/admin/standard-tasks/${t.id}`, {
                        token,
                        method: 'PATCH',
                        json: { title: v },
                      })
                      await loadTemplates(subTypeId)
                    } catch (err2) {
                      setErr((err2 as ApiError).message ?? 'Failed to update')
                      e.target.value = t.title
                    } finally {
                      setBusy(false)
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={async () => {
                    const ok = await askConfirm({
                      title: 'Remove standard task',
                      message: 'Remove this standard task?',
                      danger: true,
                      confirmLabel: 'Remove',
                    })
                    if (!ok) return
                    setBusy(true)
                    setErr(null)
                    try {
                      await apiFetch(`/admin/standard-tasks/${t.id}`, { token, method: 'DELETE' })
                      await loadTemplates(subTypeId)
                    } catch (err2) {
                      setErr((err2 as ApiError).message ?? 'Failed to delete')
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  Remove
                </button>
              </>
            )}
          </div>
        ))}
        {templates.length === 0 ? <div className="muted">No standard tasks yet for this sub-type.</div> : null}
      </div>
    </div>
  )
}
