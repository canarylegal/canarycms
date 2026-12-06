import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { apiFetch } from './api'

export type AppNotification = {
  id: string
  message: string
  createdAt: string
  read: boolean
  /** Short heading, such as the filename on a lock-release request. */
  title?: string
  /** Pending document lock-release request this note can still answer. */
  lockRequestId?: string
  /** Delivered from the server. Local notes, such as lock requests, have no source. */
  source?: 'server'
}

type NotificationsContextValue = {
  notifications: AppNotification[]
  unreadCount: number
  /** Increments when a new notification arrives during this session. */
  arrival: number
  /** Increments when a lock-release request arrives. That always opens the panel. */
  lockAttention: number
  /** When on, a new notification opens the bottom-right panel. */
  autoDisplay: boolean
  setAutoDisplay: (value: boolean) => void
  push: (message: string, options?: { lockRequestId?: string; title?: string }) => void
  /** Replace a lock-release note once the holder has answered it. */
  settleLockRequest: (requestId: string, message: string) => void
  markAllRead: () => void
  markRead: (id: string) => void
  clearAll: () => void
}

type NotificationsScopeValue = {
  setUserId: (userId: string | null) => void
}

const LEGACY_STORAGE_KEY = 'canary-app-notifications'
const AUTO_DISPLAY_KEY = 'canary-notify-auto-display'
const MAX_ITEMS = 50

function autoDisplayStorageKey(userId: string | null | undefined): string {
  return userId ? `${AUTO_DISPLAY_KEY}.${userId}` : AUTO_DISPLAY_KEY
}

function readAutoDisplay(userId: string | null | undefined): boolean {
  try {
    const raw = localStorage.getItem(autoDisplayStorageKey(userId))
    if (raw === '0') return false
    return true
  } catch {
    return true
  }
}

const NotificationsContext = createContext<NotificationsContextValue | null>(null)
const NotificationsScopeContext = createContext<NotificationsScopeValue | null>(null)

function notificationsStorageKey(userId: string | null | undefined): string | null {
  if (!userId) return null
  return `canary-app-notifications.${userId}.v1`
}

function loadStored(userId: string | null | undefined): AppNotification[] {
  const key = notificationsStorageKey(userId)
  if (!key) return []
  try {
    let raw = localStorage.getItem(key)
    if (!raw) {
      const legacy = localStorage.getItem(LEGACY_STORAGE_KEY)
      if (legacy) {
        raw = legacy
        localStorage.setItem(key, legacy)
        localStorage.removeItem(LEGACY_STORAGE_KEY)
      }
    }
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (n): n is AppNotification =>
          !!n &&
          typeof n === 'object' &&
          typeof (n as AppNotification).id === 'string' &&
          typeof (n as AppNotification).message === 'string' &&
          typeof (n as AppNotification).createdAt === 'string',
      )
      .map((n) => ({
        ...n,
        read: Boolean(n.read),
        title: typeof n.title === 'string' && n.title.trim() ? n.title.trim() : undefined,
      }))
      .slice(0, MAX_ITEMS)
  } catch {
    return []
  }
}

function demoNotifications(): AppNotification[] {
  const now = Date.now()
  const mk = (minsAgo: number, message: string, read = false): AppNotification => ({
    id: `demo-${minsAgo}-${now}`,
    message,
    createdAt: new Date(now - minsAgo * 60_000).toISOString(),
    read,
  })
  return [
    mk(2, 'Canary Sign request voided.'),
    mk(18, 'Signing reminders sent.'),
    mk(45, 'Quote converted to Active.'),
    mk(120, 'Portal contact notified by e-mail.'),
    mk(400, 'Outlook draft created with 1 file attached. Review and send from the draft window.', true),
  ]
}

function shouldSeedDemoNotifications(): boolean {
  try {
    const params = new URLSearchParams(window.location.search)
    return params.get('demoNotifications') === '1'
  } catch {
    return false
  }
}

function persist(userId: string | null | undefined, items: AppNotification[]) {
  const key = notificationsStorageKey(userId)
  if (!key) return
  try {
    const local = items.filter((item) => item.source !== 'server')
    localStorage.setItem(key, JSON.stringify(local.slice(0, MAX_ITEMS)))
  } catch {
    // ignore quota / private mode
  }
}

function newId() {
  try {
    return crypto.randomUUID()
  } catch {
    return `n-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
  }
}

export function useNotifications(): NotificationsContextValue {
  const v = useContext(NotificationsContext)
  if (!v) {
    throw new Error('useNotifications must be used within NotificationsProvider')
  }
  return v
}

/** Optional: no-op push when provider missing (e.g. standalone pages). */
export function useNotificationsOptional(): NotificationsContextValue | null {
  return useContext(NotificationsContext)
}

/** Bind notifications localStorage to the signed-in user (call from App on me.id change). */
export function useNotificationsUserScope(): NotificationsScopeValue {
  const v = useContext(NotificationsScopeContext)
  if (!v) {
    throw new Error('useNotificationsUserScope must be used within NotificationsProvider')
  }
  return v
}

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const [userId, setUserId] = useState<string | null>(null)
  const userIdRef = useRef(userId)
  const [notifications, setNotifications] = useState<AppNotification[]>(() => {
    if (typeof window !== 'undefined' && shouldSeedDemoNotifications()) {
      return demoNotifications()
    }
    return []
  })
  const [arrival, setArrival] = useState(0)
  const [lockAttention, setLockAttention] = useState(0)
  const arrivedRef = useRef(false)
  const lockAskRef = useRef(false)
  const [autoDisplay, setAutoDisplayState] = useState(true)

  useEffect(() => {
    setAutoDisplayState(readAutoDisplay(userId))
  }, [userId])

  const setAutoDisplay = useCallback((value: boolean) => {
    setAutoDisplayState(value)
    try {
      localStorage.setItem(autoDisplayStorageKey(userId), value ? '1' : '0')
    } catch {
      // ignore quota / private mode
    }
  }, [userId])

  useEffect(() => {
    if (userIdRef.current === userId) return
    userIdRef.current = userId
    if (typeof window !== 'undefined' && shouldSeedDemoNotifications()) {
      const demo = demoNotifications()
      persist(userId, demo)
      setNotifications(demo)
      return
    }
    setNotifications(loadStored(userId))
  }, [userId])

  useEffect(() => {
    if (!shouldSeedDemoNotifications()) return
    try {
      const url = new URL(window.location.href)
      if (url.searchParams.has('demoNotifications')) {
        url.searchParams.delete('demoNotifications')
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
      }
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    persist(userId, notifications)
  }, [userId, notifications])

  useEffect(() => {
    if (!userId) return
    let cancelled = false
    const seen = new Set<string>()
    let seeded = false
    async function pull() {
      try {
        const rows = await apiFetch<
          { id: string; title: string; message: string; created_at: string; read: boolean }[]
        >('/users/me/app-notifications')
        if (cancelled) return
        let arrived = false
        const serverItems: AppNotification[] = rows.map((row) => {
          if (!seen.has(row.id) && seeded && !row.read) arrived = true
          seen.add(row.id)
          return {
            id: row.id,
            title: row.title,
            message: row.message,
            createdAt: row.created_at,
            read: row.read,
            source: 'server',
          }
        })
        seeded = true
        if (arrived) arrivedRef.current = true
        setNotifications((prev) => {
          const local = prev.filter((item) => item.source !== 'server')
          return [...serverItems, ...local].slice(0, MAX_ITEMS)
        })
      } catch {
        // The session may be signed out, or in-app alerts are not available yet.
      }
    }
    void pull()
    const timer = window.setInterval(() => void pull(), 20_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [userId])

  const push = useCallback((message: string, options?: { lockRequestId?: string; title?: string }) => {
    const text = String(message || '').trim()
    if (!text) return
    const lockRequestId = options?.lockRequestId
    const title = options?.title?.trim() || undefined
    setNotifications((prev) => {
      if (lockRequestId && prev.some((n) => n.lockRequestId === lockRequestId)) return prev
      if (lockRequestId) {
        const sameText = prev.findIndex((n) => !n.lockRequestId && n.message === text)
        if (sameText >= 0) {
          const next = prev.slice()
          next[sameText] = { ...next[sameText], lockRequestId, title: title ?? next[sameText].title, read: false }
          arrivedRef.current = true
          lockAskRef.current = true
          return next
        }
      }
      arrivedRef.current = true
      lockAskRef.current = Boolean(lockRequestId)
      const next: AppNotification = {
        id: newId(),
        message: text,
        title,
        createdAt: new Date().toISOString(),
        read: false,
        lockRequestId,
      }
      return [next, ...prev].slice(0, MAX_ITEMS)
    })
  }, [])

  useEffect(() => {
    if (!arrivedRef.current && !lockAskRef.current) return
    const arrived = arrivedRef.current
    const lockAsk = lockAskRef.current
    arrivedRef.current = false
    lockAskRef.current = false
    if (arrived) setArrival((n) => n + 1)
    if (lockAsk) setLockAttention((n) => n + 1)
  }, [notifications])

  const settleLockRequest = useCallback((requestId: string, message: string) => {
    const text = message.trim()
    if (!requestId || !text) return
    setNotifications((prev) =>
      prev.map((n) =>
        n.lockRequestId === requestId ? { ...n, message: text, title: undefined, lockRequestId: undefined, read: true } : n,
      ),
    )
  }, [])

  const markAllRead = useCallback(() => {
    setNotifications((prev) => {
      if (prev.some((n) => n.source === 'server' && !n.read)) {
        void apiFetch('/users/me/app-notifications/read', { method: 'POST', json: { ids: null } }).catch(() => undefined)
      }
      if (!prev.some((n) => !n.read)) return prev
      return prev.map((n) => (n.read ? n : { ...n, read: true }))
    })
  }, [])

  const markRead = useCallback((id: string) => {
    setNotifications((prev) => {
      const item = prev.find((n) => n.id === id)
      if (item?.source === 'server' && !item.read) {
        void apiFetch('/users/me/app-notifications/read', { method: 'POST', json: { ids: [id] } }).catch(() => undefined)
      }
      return prev.map((n) => (n.id === id ? { ...n, read: true } : n))
    })
  }, [])

  const clearAll = useCallback(() => {
    setNotifications((prev) => {
      if (prev.some((n) => n.source === 'server')) {
        void apiFetch('/users/me/app-notifications/dismiss', { method: 'POST', json: { ids: null } }).catch(() => undefined)
      }
      return []
    })
  }, [])

  const unreadCount = useMemo(() => notifications.reduce((n, item) => n + (item.read ? 0 : 1), 0), [notifications])

  const value = useMemo(
    () => ({
      notifications,
      unreadCount,
      arrival,
      lockAttention,
      autoDisplay,
      setAutoDisplay,
      push,
      settleLockRequest,
      markAllRead,
      markRead,
      clearAll,
    }),
    [notifications, unreadCount, arrival, lockAttention, autoDisplay, setAutoDisplay, push, settleLockRequest, markAllRead, markRead, clearAll],
  )

  const scope = useMemo(() => ({ setUserId }), [])

  return (
    <NotificationsScopeContext.Provider value={scope}>
      <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>
    </NotificationsScopeContext.Provider>
  )
}
