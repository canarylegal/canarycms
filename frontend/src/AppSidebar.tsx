import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { apiFetch } from './api'
import { CanaryMark } from './AppBrand'
import { PrimaryNavButton } from './NavIcon'
import { useNotifications, type AppNotification } from './NotificationsProvider'
import { answerDocumentLockRequest } from './useDocumentLockRequests'
import { SupportTicketModal, type SupportTicketKind } from './SupportTicketModal'
import { useDialogs } from './DialogProvider'

export type FirmPackageStatus = {
  attached: boolean
  compatible: boolean
  fault: boolean
  package_id?: string | null
  package_version?: string | null
  label?: string | null
  requires_canary?: string | null
  canary_version: string
  message?: string | null
  detail?: string | null
}

const SIDEBAR_EXPANDED_KEY = 'canary-sidebar-expanded'
const NOTIFY_CARD_LEAVE_MS = 200
const NOTIFY_PANEL_LEAVE_MS = 160

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function readSidebarExpanded(): boolean {
  try {
    const raw = localStorage.getItem(SIDEBAR_EXPANDED_KEY)
    // Explicit preference only - default collapsed until the user expands once.
    if (raw === '1') return true
    if (raw === '0') return false
    return false
  } catch {
    return false
  }
}

function persistSidebarExpanded(expanded: boolean) {
  try {
    localStorage.setItem(SIDEBAR_EXPANDED_KEY, expanded ? '1' : '0')
  } catch {
    // ignore
  }
}

function NotifyGearIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.2 7.2 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.5.42l-.36 2.54c-.58.22-1.12.53-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.71 8.84a.5.5 0 0 0 .12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.31.6.22l2.39-.96c.51.41 1.05.72 1.63.94l.36 2.54c.05.24.26.42.5.42h3.84c.24 0 .45-.18.5-.42l.36-2.54c.58-.22 1.12-.53 1.63-.94l2.39.96c.22.09.47 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z"
      />
    </svg>
  )
}

function NotifyMinimiseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M5 12.75h14v1.5H5z" />
    </svg>
  )
}

function NotifyCloseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12 19 6.4 17.6 5 12 10.6z" />
    </svg>
  )
}

const LOCK_RELEASE_ASK = /^(.+) asked you to release the lock on (.+)\.$/

function notificationCopy(note: AppNotification): { title: string | null; body: string } {
  const stored = note.title?.trim()
  if (stored) {
    const suffix = ` on ${stored}.`
    if (note.message.endsWith(suffix)) {
      return { title: stored, body: `${note.message.slice(0, -suffix.length)}.` }
    }
    return { title: stored, body: note.message }
  }
  if (note.lockRequestId) {
    const match = note.message.match(LOCK_RELEASE_ASK)
    if (match) return { title: match[2], body: `${match[1]} asked you to release the lock.` }
  }
  return { title: null, body: note.message }
}

function formatNotifyTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  try {
    return d.toLocaleString(undefined, {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return d.toISOString()
  }
}

export type AppSidebarView =
  | 'main-menu'
  | 'quotes'
  | 'tasks'
  | 'case-menu'
  | 'contacts'
  | 'calendar'
  | 'portal-summary'
  | 'accounts'
  | 'reports'
  | 'user-settings'
  | 'admin-console'

type Props = {
  view: AppSidebarView
  /** Open matter is a quote - keep Quotes highlighted instead of Cases. */
  caseMenuQuoteContext?: boolean
  goMainMenu: () => void
  onQuotes: () => void
  onCalendar: () => void
  onTasks: () => void
  onContacts: () => void
  onPortalSummary?: () => void
  onAccounts: () => void
  onReports: () => void
  onUserSettings: () => void
  onAdminConsole: () => void
  canAccessAccounts: boolean
  canRunReports?: boolean
  canAdminConsole: boolean
  portalSummaryEnabled?: boolean
  onLogout: () => void
  /** Auth token for firm-package status (Phase 6 fault marker). */
  token?: string | null
}

/** Primary app navigation - vertical sidebar (Option 4). */
export function AppSidebar({
  view,
  caseMenuQuoteContext = false,
  goMainMenu,
  onQuotes,
  onCalendar,
  onTasks,
  onContacts,
  onPortalSummary,
  onAccounts,
  onReports,
  onUserSettings,
  onAdminConsole,
  canAccessAccounts,
  canRunReports = true,
  canAdminConsole,
  portalSummaryEnabled = false,
  onLogout,
  token = null,
}: Props) {
  const [expanded, setExpanded] = useState(readSidebarExpanded)
  const [notifyOpen, setNotifyOpen] = useState(false)
  const [panelClosing, setPanelClosing] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [tuckedIds, setTuckedIds] = useState<Set<string>>(() => new Set())
  const [leavingIds, setLeavingIds] = useState<Set<string>>(() => new Set())
  const [leaveHeights, setLeaveHeights] = useState<Map<string, number>>(() => new Map())
  const notifyWrapRef = useRef<HTMLDivElement>(null)
  const brandBtnRef = useRef<HTMLButtonElement>(null)
  const leaveTimers = useRef<Map<string, number>>(new Map())
  const pendingDismissRef = useRef<Set<string>>(new Set())
  const panelCloseTimer = useRef(0)
  const arrivalSeen = useRef(0)
  const lockAttentionSeen = useRef(0)
  const supportWrapRef = useRef<HTMLDivElement>(null)
  const supportBtnRef = useRef<HTMLButtonElement>(null)
  const [supportMenuOpen, setSupportMenuOpen] = useState(false)
  const [supportMenuPos, setSupportMenuPos] = useState<{ top: number; left: number } | null>(null)
  const [ticketKind, setTicketKind] = useState<SupportTicketKind | null>(null)
  const [firmPackage, setFirmPackage] = useState<FirmPackageStatus | null>(null)
  const { notifications, unreadCount, arrival, lockAttention, autoDisplay, setAutoDisplay, markRead, clearAll, settleLockRequest } = useNotifications()
  const notificationsRef = useRef(notifications)
  const tuckedRef = useRef(tuckedIds)
  const showHistoryRef = useRef(showHistory)
  const notifyOpenRef = useRef(notifyOpen)
  notificationsRef.current = notifications
  tuckedRef.current = tuckedIds
  showHistoryRef.current = showHistory
  notifyOpenRef.current = notifyOpen
  const [answeringLockId, setAnsweringLockId] = useState<string | null>(null)
  const { alert } = useDialogs()
  const firmFault = Boolean(firmPackage?.fault)

  useEffect(() => {
    if (!token) {
      setFirmPackage(null)
      return
    }
    let cancelled = false
    void apiFetch<FirmPackageStatus>('/firm-package/status', { token })
      .then((s) => {
        if (!cancelled) setFirmPackage(s)
      })
      .catch(() => {
        if (!cancelled) setFirmPackage(null)
      })
    return () => {
      cancelled = true
    }
  }, [token])

  // Keep preference in sync across remounts / other tabs.
  useEffect(() => {
    function syncFromStorage() {
      setExpanded(readSidebarExpanded())
    }
    window.addEventListener('storage', syncFromStorage)
    window.addEventListener('focus', syncFromStorage)
    return () => {
      window.removeEventListener('storage', syncFromStorage)
      window.removeEventListener('focus', syncFromStorage)
    }
  }, [])

  useEffect(() => {
    if (arrival === arrivalSeen.current) return
    arrivalSeen.current = arrival
    if (!autoDisplay) return
    if (panelCloseTimer.current) {
      window.clearTimeout(panelCloseTimer.current)
      panelCloseTimer.current = 0
      setPanelClosing(false)
    }
    setShowHistory(false)
    setSettingsOpen(false)
    setTuckedIds(new Set())
    setNotifyOpen(true)
  }, [arrival, autoDisplay])

  useEffect(() => {
    if (lockAttention === lockAttentionSeen.current) return
    lockAttentionSeen.current = lockAttention
    if (lockAttention === 0) return
    if (panelCloseTimer.current) {
      window.clearTimeout(panelCloseTimer.current)
      panelCloseTimer.current = 0
      setPanelClosing(false)
    }
    setShowHistory(false)
    setSettingsOpen(false)
    setTuckedIds(new Set())
    setNotifyOpen(true)
  }, [lockAttention])

  const closeNotifyPanel = useCallback(() => {
    if (!notifyOpenRef.current || panelCloseTimer.current) return
    if (prefersReducedMotion()) {
      setSettingsOpen(false)
      setNotifyOpen(false)
      return
    }
    setPanelClosing(true)
    panelCloseTimer.current = window.setTimeout(() => {
      panelCloseTimer.current = 0
      setPanelClosing(false)
      setSettingsOpen(false)
      setNotifyOpen(false)
    }, NOTIFY_PANEL_LEAVE_MS)
  }, [])

  useEffect(() => {
    const timers = leaveTimers.current
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer)
      if (panelCloseTimer.current) window.clearTimeout(panelCloseTimer.current)
    }
  }, [])

  useEffect(() => {
    if (!notifyOpen) return
    function onDocMouseDown(e: MouseEvent) {
      const wrap = notifyWrapRef.current
      const panel = document.getElementById('app-sidebar-notify-panel')
      const t = e.target
      if (!(t instanceof Node)) return
      if (wrap?.contains(t) || panel?.contains(t)) return
      closeNotifyPanel()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      if (e.target instanceof Element) {
        const foreignDialog = e.target.closest('[role="dialog"]')
        const panel = document.getElementById('app-sidebar-notify-panel')
        if (foreignDialog && foreignDialog !== panel && !panel?.contains(foreignDialog)) return
      }
      e.preventDefault()
      if (settingsOpen) {
        document
          .getElementById('app-sidebar-notify-panel')
          ?.querySelector<HTMLButtonElement>('button[aria-label="Notification settings"]')
          ?.focus()
        setSettingsOpen(false)
        return
      }
      brandBtnRef.current?.focus()
      closeNotifyPanel()
    }
    document.addEventListener('mousedown', onDocMouseDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [notifyOpen, settingsOpen, closeNotifyPanel])

  function openNotifications() {
    if (panelCloseTimer.current) {
      window.clearTimeout(panelCloseTimer.current)
      panelCloseTimer.current = 0
      setPanelClosing(false)
      setNotifyOpen(true)
      return
    }
    if (notifyOpen) {
      closeNotifyPanel()
      return
    }
    setShowHistory(false)
    setSettingsOpen(false)
    setTuckedIds(new Set())
    setNotifyOpen(true)
  }

  function playCardLeave(id: string, commit: () => void) {
    if (showHistoryRef.current || prefersReducedMotion()) {
      commit()
      return
    }
    if (leaveTimers.current.has(id)) return
    const node = document.querySelector<HTMLElement>(`[data-notify-id="${CSS.escape(id)}"]`)
    const height = node ? Math.ceil(node.getBoundingClientRect().height) : 160
    setLeaveHeights((prev) => {
      const next = new Map(prev)
      next.set(id, height)
      return next
    })
    setLeavingIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
    const timer = window.setTimeout(() => {
      leaveTimers.current.delete(id)
      setLeavingIds((prev) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      setLeaveHeights((prev) => {
        if (!prev.has(id)) return prev
        const next = new Map(prev)
        next.delete(id)
        return next
      })
      commit()
    }, NOTIFY_CARD_LEAVE_MS)
    leaveTimers.current.set(id, timer)
  }

  function closeNotification(id: string) {
    pendingDismissRef.current.add(id)
    playCardLeave(id, () => {
      markRead(id)
      const history = showHistoryRef.current
      const pending = pendingDismissRef.current
      const stillShown = notificationsRef.current.filter((n) => {
        if (pending.has(n.id) || tuckedRef.current.has(n.id)) return history
        if (history) return true
        return !n.read
      })
      pending.delete(id)
      if (!history && stillShown.length === 0 && leaveTimers.current.size === 0) {
        setSettingsOpen(false)
        setNotifyOpen(false)
      }
    })
  }

  function minimiseNotification(id: string) {
    pendingDismissRef.current.add(id)
    playCardLeave(id, () => {
      setTuckedIds((prev) => {
        const next = new Set(prev)
        next.add(id)
        return next
      })
      const history = showHistoryRef.current
      const pending = pendingDismissRef.current
      const stillShown = notificationsRef.current.filter((n) => {
        if (n.id === id || pending.has(n.id) || tuckedRef.current.has(n.id)) return false
        return history || !n.read
      })
      pending.delete(id)
      if (!history && stillShown.length === 0 && leaveTimers.current.size === 0) {
        setSettingsOpen(false)
        setNotifyOpen(false)
      }
    })
  }

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => {
      const next = !prev
      persistSidebarExpanded(next)
      return next
    })
  }, [])

  useLayoutEffect(() => {
    if (!supportMenuOpen) {
      setSupportMenuPos(null)
      return
    }
    function place() {
      const btn = supportBtnRef.current
      if (!btn) return
      const r = btn.getBoundingClientRect()
      const width = 220
      let left = r.right + 8
      if (left + width > window.innerWidth - 8) {
        left = Math.max(8, r.left)
      }
      const menuH = 96
      let top = r.bottom - menuH
      if (top < 8) top = 8
      setSupportMenuPos({ top, left })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [supportMenuOpen, expanded])

  useEffect(() => {
    if (!supportMenuOpen) return
    function onDocMouseDown(e: MouseEvent) {
      const wrap = supportWrapRef.current
      const panel = document.getElementById('app-sidebar-support-menu')
      const t = e.target
      if (!(t instanceof Node)) return
      if (wrap?.contains(t) || panel?.contains(t)) return
      setSupportMenuOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setSupportMenuOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [supportMenuOpen])

  const badgeLabel = String(unreadCount)
  const shownNotifications = showHistory
    ? notifications
    : notifications.filter((n) => leavingIds.has(n.id) || (!n.read && !tuckedIds.has(n.id)))
  const stackedNotifications = [...shownNotifications].reverse()
  const displayedNotifications = showHistory ? shownNotifications : stackedNotifications
  const topNotificationId = stackedNotifications[0]?.id

  function openTicket(kind: SupportTicketKind) {
    setSupportMenuOpen(false)
    setTicketKind(kind)
  }

  return (
    <aside
      className={`appSidebar${expanded ? ' appSidebar--expanded' : ' appSidebar--collapsed'}`}
      aria-expanded={expanded}
    >
      <div className="appSidebarBrandWrap" ref={notifyWrapRef}>
        <button
          ref={brandBtnRef}
          type="button"
          className={`appSidebarBrand appSidebarBrand--button${firmFault ? ' appSidebarBrand--fault' : ''}`}
          aria-label={
            firmFault
              ? `${firmPackage?.message || 'Firm package incompatible'}. ${firmPackage?.detail || ''}`.trim()
              : unreadCount
                ? `Notifications, ${unreadCount} unread`
                : 'Notifications'
          }
          aria-haspopup="dialog"
          aria-expanded={notifyOpen}
          aria-invalid={firmFault || undefined}
          title={
            firmFault
              ? [firmPackage?.message, firmPackage?.detail].filter(Boolean).join(' - ')
              : 'Notifications'
          }
          onClick={openNotifications}
        >
          <span className="appSidebarNotifyMark">
            {firmFault ? (
              <span className="appSidebarFirmFaultMark" aria-hidden>
                !
              </span>
            ) : (
              <CanaryMark className="appBrandMark" size="sidebar" />
            )}
            {unreadCount > 0 ? (
              <span className="appSidebarNotifyBadge" aria-hidden>
                {badgeLabel}
              </span>
            ) : null}
          </span>
          <span className="appSidebarBrandName" aria-hidden={!expanded}>
            {firmFault ? 'Fault' : 'Canary'}
          </span>
        </button>
        {notifyOpen || panelClosing ? (
              <div
                id="app-sidebar-notify-panel"
                className={`appSidebarNotifyPanel${showHistory ? ' appSidebarNotifyPanel--history' : ''}${panelClosing ? ' appSidebarNotifyPanel--closing' : ''}`}
                role="dialog"
                aria-label={firmFault ? 'Firm package fault and notifications' : 'Notifications'}
              >
                {firmFault ? (
                  <div className="appSidebarFirmFaultBanner" role="alert">
                    <strong>{firmPackage?.message || 'Firm package incompatible'}</strong>
                    {firmPackage?.detail ? (
                      <p className="appSidebarFirmFaultDetail">{firmPackage.detail}</p>
                    ) : null}
                    <p className="muted" style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.45 }}>
                      Canary core is running. Firm features are disabled until the package and Canary
                      versions match. Admins: see Admin → Deploy.
                    </p>
                  </div>
                ) : null}
                {showHistory ? (
                  <div className="appSidebarNotifyHistoryHead">
                    <button
                      type="button"
                      className="btnLink appSidebarNotifyClear"
                      onClick={() => {
                        setSettingsOpen(false)
                        setShowHistory(false)
                      }}
                    >
                      Unread
                    </button>
                    <div className="appSidebarNotifyHeadActions">
                      {notifications.length > 0 ? (
                        <button type="button" className="btnLink appSidebarNotifyClear" onClick={() => clearAll()}>
                          Clear all
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="appSidebarNotifyIconBtn"
                        aria-label="Notification settings"
                        aria-expanded={settingsOpen}
                        onClick={() => setSettingsOpen((open) => !open)}
                      >
                        <NotifyGearIcon />
                      </button>
                    </div>
                  </div>
                ) : null}
                {settingsOpen ? (
                  <div className="appSidebarNotifySettings" role="dialog" aria-label="Notification settings">
                    <div className="appSidebarNotifySettingsHead">
                      <strong>Notification settings</strong>
                      <button
                        type="button"
                        className="appSidebarNotifyIconBtn"
                        aria-label="Close settings"
                        onClick={() => setSettingsOpen(false)}
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    </div>
                    <label className="appSidebarNotifySettingsChoice">
                      <input
                        type="checkbox"
                        checked={autoDisplay}
                        onChange={(event) => setAutoDisplay(event.target.checked)}
                      />
                      <span>Automatically display new notifications</span>
                    </label>
                    <p className="muted appSidebarNotifySettingsHint">
                      When this is off, new notifications update the count on the Canary icon until you open them. A lock-release request still opens on its own.
                    </p>
                  </div>
                ) : null}
                {displayedNotifications.length === 0 ? (
                  <div className="appSidebarNotifyEmpty muted">
                    {showHistory ? null : (
                      <div className="appSidebarNotifyItemTop">
                        <button
                          type="button"
                          className="btnLink appSidebarNotifyClear"
                          onClick={() => {
                            setSettingsOpen(false)
                            setShowHistory(true)
                          }}
                        >
                          Full history
                        </button>
                        <button
                          type="button"
                          className="appSidebarNotifyIconBtn"
                          aria-label="Notification settings"
                          aria-expanded={settingsOpen}
                          onClick={() => setSettingsOpen((open) => !open)}
                        >
                          <NotifyGearIcon />
                        </button>
                      </div>
                    )}
                    {showHistory ? 'No notifications yet.' : 'No unread notifications.'}
                  </div>
                ) : (
                  <ul className="appSidebarNotifyList">
                    {displayedNotifications.map((n) => {
                      const isTop = !showHistory && n.id === topNotificationId
                      const itemTools = n.read ? null : (
                        <>
                          {showHistory ? null : (
                            <button
                              type="button"
                              className="appSidebarNotifyIconBtn"
                              aria-label="Minimise"
                              onClick={() => minimiseNotification(n.id)}
                            >
                              <NotifyMinimiseIcon />
                            </button>
                          )}
                          <button
                            type="button"
                            className="appSidebarNotifyIconBtn"
                            aria-label="Close"
                            onClick={() => closeNotification(n.id)}
                          >
                            <NotifyCloseIcon />
                          </button>
                        </>
                      )
                      const copy = notificationCopy(n)
                      const leaving = leavingIds.has(n.id)
                      return (
                      <li
                        key={n.id}
                        data-notify-id={n.id}
                        className={`appSidebarNotifyItem${n.read ? '' : ' appSidebarNotifyItem--unread'}${leaving ? ' appSidebarNotifyItem--leaving' : ''}`}
                        style={leaving ? ({ '--notify-leave-height': `${leaveHeights.get(n.id) ?? 160}px` } as CSSProperties) : undefined}
                      >
                        {isTop ? (
                          <div className="appSidebarNotifyItemTop">
                            <button
                              type="button"
                              className="btnLink appSidebarNotifyClear"
                              onClick={() => {
                                setSettingsOpen(false)
                                setShowHistory((current) => !current)
                              }}
                            >
                              {showHistory ? 'Unread' : 'Full history'}
                            </button>
                            <div className="appSidebarNotifyHeadActions">
                              <button
                                type="button"
                                className="appSidebarNotifyIconBtn"
                                aria-label="Notification settings"
                                aria-expanded={settingsOpen}
                                onClick={() => setSettingsOpen((open) => !open)}
                              >
                                <NotifyGearIcon />
                              </button>
                              {itemTools}
                            </div>
                          </div>
                        ) : itemTools ? (
                          <div className="appSidebarNotifyItemTools">{itemTools}</div>
                        ) : null}
                        {copy.title ? <div className="appSidebarNotifyTitle">{copy.title}</div> : null}
                        <div className="appSidebarNotifyMessage">{copy.body}</div>
                        {n.lockRequestId ? (
                          <div className="appSidebarNotifyActions">
                            <button
                              type="button"
                              className="btn primary"
                              disabled={answeringLockId === n.lockRequestId}
                              onClick={() => {
                                const requestId = n.lockRequestId
                                if (!requestId) return
                                setAnsweringLockId(requestId)
                                void answerDocumentLockRequest(requestId, 'approve')
                                  .then((message) => settleLockRequest(requestId, message))
                                  .catch((error: unknown) => {
                                    const message = error instanceof Error ? error.message : 'Could not release the lock'
                                    void alert(message, 'Release lock')
                                  })
                                  .finally(() => setAnsweringLockId((current) => (current === requestId ? null : current)))
                              }}
                            >
                              Release lock
                            </button>
                            <button
                              type="button"
                              className="btn"
                              disabled={answeringLockId === n.lockRequestId}
                              onClick={() => {
                                const requestId = n.lockRequestId
                                if (!requestId) return
                                setAnsweringLockId(requestId)
                                void answerDocumentLockRequest(requestId, 'decline')
                                  .then((message) => settleLockRequest(requestId, message))
                                  .catch((error: unknown) => {
                                    const message = error instanceof Error ? error.message : 'Could not keep the lock'
                                    void alert(message, 'Keep lock')
                                  })
                                  .finally(() => setAnsweringLockId((current) => (current === requestId ? null : current)))
                              }}
                            >
                              Keep lock
                            </button>
                          </div>
                        ) : null}
                        <div className="appSidebarNotifyTime muted">{formatNotifyTime(n.createdAt)}</div>
                      </li>
                      )
                    })}
                  </ul>
                )}
              </div>
        ) : null}
      </div>
      <nav className="appSidebarNav" aria-label="Primary">
        <PrimaryNavButton
          layout="sidebar"
          collapsed={!expanded}
          name="main-menu"
          label="Cases"
          active={view === 'main-menu' || (view === 'case-menu' && !caseMenuQuoteContext)}
          onClick={goMainMenu}
        />
        <PrimaryNavButton
          layout="sidebar"
          collapsed={!expanded}
          name="quotes"
          label="Quotes"
          active={view === 'quotes' || (view === 'case-menu' && caseMenuQuoteContext)}
          onClick={onQuotes}
        />
        <PrimaryNavButton
          layout="sidebar"
          collapsed={!expanded}
          name="calendar"
          label="Calendar"
          active={view === 'calendar'}
          onClick={onCalendar}
        />
        <PrimaryNavButton
          layout="sidebar"
          collapsed={!expanded}
          name="tasks"
          label="Tasks"
          active={view === 'tasks'}
          onClick={onTasks}
        />
        <PrimaryNavButton
          layout="sidebar"
          collapsed={!expanded}
          name="contacts"
          label="Contacts"
          active={view === 'contacts'}
          onClick={onContacts}
        />
        {portalSummaryEnabled && onPortalSummary ? (
          <PrimaryNavButton
            layout="sidebar"
            collapsed={!expanded}
            name="portal-summary"
            label="Portal"
            active={view === 'portal-summary'}
            onClick={onPortalSummary}
          />
        ) : null}
        {canAccessAccounts ? (
          <PrimaryNavButton
            layout="sidebar"
            collapsed={!expanded}
            name="accounts"
            label="Accounts"
            active={view === 'accounts'}
            onClick={onAccounts}
          />
        ) : null}
        {canRunReports ? (
          <PrimaryNavButton
            layout="sidebar"
            collapsed={!expanded}
            name="reports"
            label="Reports"
            active={view === 'reports'}
            onClick={onReports}
          />
        ) : null}
        <div className="appSidebarNavDivider" role="separator" aria-hidden />
        <PrimaryNavButton
          layout="sidebar"
          collapsed={!expanded}
          name="user-settings"
          label="User Settings"
          active={view === 'user-settings'}
          onClick={onUserSettings}
        />
        {canAdminConsole ? (
          <PrimaryNavButton
            layout="sidebar"
            collapsed={!expanded}
            name="admin-console"
            label="Admin Settings"
            active={view === 'admin-console'}
            onClick={onAdminConsole}
          />
        ) : null}
      </nav>
      <div className="appSidebarFooter">
        <div className="appSidebarSupportWrap" ref={supportWrapRef}>
          <button
            type="button"
            ref={supportBtnRef}
            className="appSidebarSignOut appSidebarSupport"
            onClick={() => setSupportMenuOpen((o) => !o)}
            aria-label="Support"
            aria-haspopup="menu"
            aria-expanded={supportMenuOpen}
            title={expanded ? undefined : 'Support'}
          >
            <svg className="appSidebarSignOutIcon" width={16} height={16} viewBox="0 0 24 24" fill="none" aria-hidden>
              <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
              <path
                d="M9.5 9.5a2.5 2.5 0 114 2c-.7.5-1.5 1-1.5 2v.5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="12" cy="17" r="1" fill="currentColor" />
            </svg>
            <span className="appSidebarSignOutLabel">Support</span>
          </button>
          {supportMenuOpen && supportMenuPos
            ? createPortal(
                <div
                  id="app-sidebar-support-menu"
                  className="appSidebarSupportMenu"
                  role="menu"
                  aria-label="Support options"
                  style={{ top: supportMenuPos.top, left: supportMenuPos.left }}
                >
                  <button type="button" role="menuitem" className="appSidebarSupportMenuItem" onClick={() => openTicket('support')}>
                    Submit support ticket
                  </button>
                  <button type="button" role="menuitem" className="appSidebarSupportMenuItem" onClick={() => openTicket('bug')}>
                    Report bug
                  </button>
                </div>,
                document.body,
              )
            : null}
        </div>
        <button
          type="button"
          className="appSidebarSignOut"
          onClick={onLogout}
          aria-label="Sign out"
          title={expanded ? undefined : 'Sign out'}
        >
          <svg className="appSidebarSignOutIcon" width={16} height={16} viewBox="0 0 24 24" fill="none" aria-hidden>
            <path
              d="M10 17l5-5-5-5M15 12H4M20 4v16"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="appSidebarSignOutLabel">Sign out</span>
        </button>
        <button
          type="button"
          className="appSidebarToggle"
          aria-expanded={expanded}
          aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
          title={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
          onClick={toggleExpanded}
        >
          <svg className="appSidebarToggleIcon" width={16} height={16} viewBox="0 0 24 24" fill="none" aria-hidden>
            {expanded ? (
              <path d="M15 6l-6 6 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            ) : (
              <path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            )}
          </svg>
          <span className="appSidebarToggleLabel">{expanded ? 'Collapse' : 'Expand'}</span>
        </button>
      </div>
      <SupportTicketModal
        open={ticketKind != null}
        kind={ticketKind ?? 'support'}
        onClose={() => setTicketKind(null)}
        onSubmitted={() => {
          void alert('Thanks - your message has been sent to Canary support.', 'Sent')
        }}
      />
    </aside>
  )
}
