import { useEffect } from 'react'
import type { AppSidebarView } from './AppSidebar'
import { isCaseContextMenuOpen, isEditableKeyboardTarget, isModalBlockingKeyboard } from './keyboardUtils'

export type PrimaryNavId = Exclude<AppSidebarView, 'case-menu'>

function buildPrimaryNavItems(
  canAccessAccounts: boolean,
  canAdminConsole: boolean,
  portalSummaryEnabled: boolean,
  canRunReports: boolean,
): PrimaryNavId[] {
  const items: PrimaryNavId[] = ['main-menu', 'quotes', 'calendar', 'tasks', 'contacts']
  if (portalSummaryEnabled) items.push('portal-summary')
  if (canAccessAccounts) items.push('accounts')
  if (canRunReports) items.push('reports')
  items.push('user-settings')
  if (canAdminConsole) items.push('admin-console')
  return items
}

function resolvePrimaryNavView(view: AppSidebarView, caseMenuQuoteContext = false): PrimaryNavId {
  if (view === 'case-menu') return caseMenuQuoteContext ? 'quotes' : 'main-menu'
  return view
}

type NavigateHandlers = Record<PrimaryNavId, () => void>

export function usePrimaryNavKeyboard({
  enabled,
  view,
  caseMenuQuoteContext = false,
  canAccessAccounts,
  canRunReports,
  canAdminConsole,
  portalSummaryEnabled,
  onNavigate,
}: {
  enabled: boolean
  view: AppSidebarView
  /** When viewing a quote matter, treat sidebar focus as Quotes rather than Cases. */
  caseMenuQuoteContext?: boolean
  canAccessAccounts: boolean
  canRunReports: boolean
  canAdminConsole: boolean
  portalSummaryEnabled: boolean
  onNavigate: NavigateHandlers
}) {
  useEffect(() => {
    if (!enabled) return

    function onKeyDown(e: KeyboardEvent) {
      if (!e.shiftKey || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
      if (e.altKey || e.ctrlKey || e.metaKey) return
      if (isEditableKeyboardTarget(e.target) || isModalBlockingKeyboard() || isCaseContextMenuOpen()) return

      const items = buildPrimaryNavItems(canAccessAccounts, canAdminConsole, portalSummaryEnabled, canRunReports)
      if (items.length === 0) return

      const current = resolvePrimaryNavView(view, caseMenuQuoteContext)
      let index = items.indexOf(current)
      if (index < 0) index = 0

      const delta = e.key === 'ArrowDown' ? 1 : -1
      const next = items[(index + delta + items.length) % items.length]
      e.preventDefault()
      onNavigate[next]()
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    enabled,
    view,
    caseMenuQuoteContext,
    canAccessAccounts,
    canRunReports,
    canAdminConsole,
    portalSummaryEnabled,
    onNavigate,
  ])
}
