import type { MatterScope } from './userUiPreferences'

/** My matters or every matter, for the Tasks, Portal, and Quotes menus. */
export function MatterScopeToggle({
  value,
  onChange,
}: {
  value: MatterScope
  onChange: (next: MatterScope) => void
}) {
  return (
    <div className="ledgerFilterGroup matterScopeToggle" role="group" aria-label="Matters">
      <button
        type="button"
        className={`btn${value === 'mine' ? ' ledgerFilterActive' : ''}`}
        aria-pressed={value === 'mine'}
        onClick={() => onChange('mine')}
      >
        My matters
      </button>
      <button
        type="button"
        className={`btn${value === 'all' ? ' ledgerFilterActive' : ''}`}
        aria-pressed={value === 'all'}
        onClick={() => onChange('all')}
      >
        All matters
      </button>
    </div>
  )
}
