import { useEffect, useRef, useState } from 'react'
import { apiFetch, type ApiError } from './api'
import { SearchInput } from './SearchInput'
import type { UserSummary } from './types'

type TeamOut = { user_ids: string[] }

export const TEAM_MEMBER_LIMIT = 5
export const CASE_SUPPORT_LIMIT = 5

export function AddSupportField({
  staff,
  feeEarnerId,
  selected,
  onChange,
  disabled,
}: {
  staff: UserSummary[]
  feeEarnerId: string
  selected: string[]
  onChange: (ids: string[]) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const choices = staff.filter((user) => user.is_active && user.id !== feeEarnerId)
  const selectedCount = selected.filter((id) => choices.some((user) => user.id === id)).length
  const atLimit = selectedCount >= CASE_SUPPORT_LIMIT
  return (
    <div className="addSupport">
      <button
        type="button"
        className="btn"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        + Add support
      </button>
      {selectedCount > 0 ? <span className="muted">{selectedCount} selected</span> : null}
      <span className="muted">Up to {CASE_SUPPORT_LIMIT} support members.</span>
      {open ? (
        <ul className="addSupportList">
          {choices.map((user) => (
            <li key={user.id}>
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(user.id)}
                  disabled={disabled || (atLimit && !selected.includes(user.id))}
                  onChange={(event) => {
                    onChange(
                      event.target.checked
                        ? [...selected.filter((id) => id !== user.id), user.id]
                        : selected.filter((id) => id !== user.id),
                    )
                  }}
                />
                <span>{user.display_name}</span>
              </label>
            </li>
          ))}
          {choices.length === 0 ? <li className="muted">No other staff.</li> : null}
        </ul>
      ) : null}
    </div>
  )
}

function staffMatches(user: UserSummary, needle: string) {
  return [user.display_name, user.email, user.initials].some((value) =>
    (value ?? '').toLowerCase().includes(needle),
  )
}

export function UserTeamCard({ token, selfId }: { token: string; selfId: string }) {
  const [staff, setStaff] = useState<UserSummary[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selectedRef = useRef(selected)
  const saveSeq = useRef(0)
  selectedRef.current = selected

  useEffect(() => {
    let active = true
    setError(null)
    void Promise.all([
      apiFetch<UserSummary[]>('/users', { token }),
      apiFetch<TeamOut>('/users/me/team', { token }),
    ])
      .then(([people, team]) => {
        if (!active) return
        setStaff(people.filter((user) => user.is_active && user.id !== selfId))
        setSelected(team.user_ids.filter((id) => id !== selfId))
      })
      .catch((caught: unknown) => {
        if (!active) return
        setError((caught as ApiError).message ?? 'Could not load your team.')
      })
    return () => {
      active = false
    }
  }, [token, selfId])

  const needle = query.trim().toLowerCase()
  const teamFull = selected.length >= TEAM_MEMBER_LIMIT
  const selectedPeople = selected
    .map((id) => staff.find((user) => user.id === id))
    .filter((user): user is UserSummary => Boolean(user))
  const matches = needle
    ? staff.filter((user) => !selected.includes(user.id) && staffMatches(user, needle))
    : []

  async function persist(next: string[]) {
    const seq = ++saveSeq.current
    selectedRef.current = next
    setSelected(next)
    setBusy(true)
    setError(null)
    try {
      const team = await apiFetch<TeamOut>('/users/me/team', {
        token,
        method: 'PUT',
        json: { user_ids: next },
      })
      if (seq !== saveSeq.current) return
      const stored = team.user_ids.filter((id) => id !== selfId)
      selectedRef.current = stored
      setSelected(stored)
    } catch (caught: unknown) {
      if (seq !== saveSeq.current) return
      setError((caught as ApiError).message ?? 'Could not update your team.')
      try {
        const team = await apiFetch<TeamOut>('/users/me/team', { token })
        if (seq === saveSeq.current) {
          const stored = team.user_ids.filter((id) => id !== selfId)
          selectedRef.current = stored
          setSelected(stored)
        }
      } catch {
        // The error above is enough when the reload also fails.
      }
    } finally {
      if (seq === saveSeq.current) setBusy(false)
    }
  }

  function addMember(id: string) {
    if (selectedRef.current.includes(id) || selectedRef.current.length >= TEAM_MEMBER_LIMIT) return
    setQuery('')
    void persist([...selectedRef.current, id])
  }

  function removeMember(id: string) {
    void persist(selectedRef.current.filter((memberId) => memberId !== id))
  }

  return (
    <section className="card" style={{ padding: 16 }}>
      <h3 className="mutedFlush">Team</h3>
      <p className="muted mutedFlush">
        These people are added as support when a matter is opened in your name. A team can include up to{' '}
        {TEAM_MEMBER_LIMIT} people. Support already saved on a matter stays as it is.
      </p>
      {error ? <div className="error">{error}</div> : null}
      <SearchInput
        value={query}
        placeholder="Search staff"
        aria-label="Search staff"
        disabled={busy}
        onChange={(event) => setQuery(event.target.value)}
        onClear={() => setQuery('')}
      />
      {teamFull ? (
        <p className="muted">A team can have up to {TEAM_MEMBER_LIMIT} people.</p>
      ) : needle ? (
        <div className="teamSearchResults" role="listbox" aria-label="Staff search results">
          {matches.length === 0 ? (
            <div className="muted">No staff match.</div>
          ) : (
            matches.map((user) => (
              <button
                key={user.id}
                type="button"
                className="listCard teamSearchHit"
                disabled={busy}
                onClick={() => addMember(user.id)}
              >
                <span className="listTitle">{user.display_name}</span>
                <span className="muted">{user.email}</span>
              </button>
            ))
          )}
        </div>
      ) : (
        <p className="muted">Search for a colleague, then click their name.</p>
      )}
      {selectedPeople.length === 0 ? (
        <p className="muted teamMemberEmpty">No one on your team yet.</p>
      ) : (
        <ul className="teamMemberList" aria-label="Team members">
          {selectedPeople.map((user) => (
            <li key={user.id} className="listCard row" style={{ justifyContent: 'space-between' }}>
              <span>{user.display_name}</span>
              <button type="button" className="btn" disabled={busy} onClick={() => removeMember(user.id)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
