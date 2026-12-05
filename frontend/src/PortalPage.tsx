import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { applyAuthHeaders, apiUrl, browserAbsoluteApiUrl, formatApiErrorDetail } from './api'
import { decodeFolderPathForDisplay } from './case/folderPathCodec'
import { PortalCanarySignPanel } from './PortalCanarySignPanel'
import { PortalFormFillPanel } from './PortalFormFillPanel'
import { PortalNotificationSettings } from './PortalNotificationSettings'
import { PortalQuotePanel } from './PortalQuotePanel'
import { PortalSharedFolder } from './PortalSharedFolder'
import { PortalLayout, type PortalBrandingConfig } from './portal/PortalBranding'
import type {
  PortalAuthOut,
  PortalBrowseOut,
  PortalCanarySignExchangeOut,
  PortalCanarySignOut,
  PortalClientActionItemOut,
  PortalClientActionsOut,
  PortalDocusignSigningOut,
  PortalFileOut,
  PortalFormExchangeOut,
  PortalFormPendingOut,
  PortalGrantSummaryOut,
  PortalQuoteDeliveryViewOut,
  PortalQuoteExchangeOut,
  PortalSessionOut,
} from './types'

import { portalRequestError, PortalRequestError, type PortalDraft } from './portal/sessionErrors'
import { portalViewUrl, readPortalView, type PortalView } from './portal/portalView'
import { clearPortalFormDrafts } from './portal/formDraftStorage'

const PORTAL_TOKEN_KEY = 'canary_portal_token'

const DEFAULT_PORTAL_CONFIG: PortalBrandingConfig = {
  firm_name: '',
  portal_title: 'Client Portal',
  portal_logo_url: null,
  portal_logo_enabled: true,
  portal_background_color: null,
  portal_background_url: null,
  portal_font_color: null,
  portal_background_on_signed_in: true,
}

type SignInMode = 'code' | 'reset'

function getStoredPortalToken(): string {
  try {
    return sessionStorage.getItem(PORTAL_TOKEN_KEY)?.trim() ?? ''
  } catch {
    return ''
  }
}

function storePortalToken(token: string) {
  try {
    if (token) sessionStorage.setItem(PORTAL_TOKEN_KEY, token)
    else sessionStorage.removeItem(PORTAL_TOKEN_KEY)
  } catch {
    /* ignore */
  }
}

async function portalFetch<T>(
  path: string,
  opts: RequestInit & { portalToken?: string; json?: unknown; isCurrent?: () => boolean } = {},
): Promise<T> {
  const { portalToken, json, isCurrent, ...rest } = opts
  const headers = new Headers(rest.headers ?? {})
  const auth = (portalToken ?? getStoredPortalToken()).trim()
  if (auth) applyAuthHeaders(headers, auth)
  if (json !== undefined) headers.set('Content-Type', 'application/json')
  const res = await fetch(apiUrl(path), { ...rest, headers, body: json !== undefined ? JSON.stringify(json) : rest.body })
  const body = await res.text()
  if (isCurrent && !isCurrent()) throw new Error('Superseded portal request')
  let parsed: unknown = null
  if (body) {
    try {
      parsed = JSON.parse(body)
    } catch {
      parsed = body
    }
  }
  if (!res.ok) {
    throw portalRequestError(res.status, formatApiErrorDetail(parsed, res.statusText, apiUrl(path)), auth)
  }
  return parsed as T
}

function portalGrantFolderLabel(label: string | null | undefined): string {
  const raw = (label ?? '').trim()
  if (!raw) return 'Documents'
  return decodeFolderPathForDisplay(raw)
}

function uploadFolderForGrant(grant: PortalGrantSummaryOut, subfolder: string): string {
  const root = (grant.folder_path || '').trim()
  const rel = (subfolder || '').trim()
  if (!rel) return root
  return root ? `${root}/${rel}` : rel
}

type MatterGroup = {
  caseId: string
  caseTitle: string
  grants: PortalGrantSummaryOut[]
}

function buildMatterGroups(
  grants: PortalGrantSummaryOut[],
  forms: PortalFormPendingOut[],
  quotes: PortalQuoteDeliveryViewOut[],
  clientActions: PortalClientActionsOut | null = null,
): MatterGroup[] {
  const map = new Map<string, MatterGroup>()
  for (const g of grants) {
    let group = map.get(g.case_id)
    if (!group) {
      group = { caseId: g.case_id, caseTitle: g.case_title, grants: [] }
      map.set(g.case_id, group)
    }
    group.grants.push(g)
  }
  for (const f of forms) {
    if (!f.case_id) continue
    if (!map.has(f.case_id)) {
      map.set(f.case_id, { caseId: f.case_id, caseTitle: f.matter_label, grants: [] })
    }
  }
  for (const q of quotes) {
    if (!q.case_id) continue
    if (!map.has(q.case_id)) {
      map.set(q.case_id, { caseId: q.case_id, caseTitle: (q.case_title || '').trim() || 'Matter', grants: [] })
    }
  }
  const actionItems = [
    ...(clientActions?.outstanding ?? []),
    ...(clientActions?.complete ?? []),
    ...(clientActions?.inactive ?? []),
  ]
  for (const a of actionItems) {
    if (!a.case_id) continue
    const existing = map.get(a.case_id)
    if (!existing) {
      map.set(a.case_id, {
        caseId: a.case_id,
        caseTitle: (a.matter_label || '').trim() || 'Matter',
        grants: [],
      })
    } else if (!(existing.caseTitle || '').trim() || existing.caseTitle === 'Matter') {
      const label = (a.matter_label || '').trim()
      if (label) existing.caseTitle = label
    }
  }

  const outstandingByCase = new Map<string, number>()
  for (const a of clientActions?.outstanding ?? []) {
    if (!a.case_id) continue
    outstandingByCase.set(a.case_id, (outstandingByCase.get(a.case_id) ?? 0) + 1)
  }

  return Array.from(map.values()).sort((a, b) => {
    const ao = outstandingByCase.get(a.caseId) ?? 0
    const bo = outstandingByCase.get(b.caseId) ?? 0
    if (ao !== bo) return bo - ao
    return a.caseTitle.localeCompare(b.caseTitle)
  })
}

function outstandingCountForCase(
  clientActions: PortalClientActionsOut | null,
  caseId: string,
): number {
  if (!clientActions) return 0
  return clientActions.outstanding.filter((a) => a.case_id === caseId).length
}

function canarySignTokenFromLocation(): string | null {
  // DocuSign already uses ?sign= on /portal - do not claim that query for Canary.
  return window.location.pathname.match(/^\/portal\/s\/([^/]+)$/i)?.[1]?.trim() || null
}

type CanarySignRoute =
  | { kind: 'exchange'; token: string }
  | { kind: 'request' | 'home'; id: string }
  | { kind: 'unavailable' }

function readCanarySignRoute(): CanarySignRoute | null {
  const token = canarySignTokenFromLocation()
  if (token) return { kind: 'exchange', token }
  const params = new URLSearchParams(window.location.search)
  const id = params.get('signing_request')
  if (id) return { kind: params.get('view') === 'home' ? 'home' : 'request', id }
  return params.get('signing_link') === 'unavailable' ? { kind: 'unavailable' } : null
}

function signingIsFinished(signing: PortalCanarySignOut | null | undefined): boolean {
  if (!signing || signing.can_sign) return false
  const status = (signing.status || '').toLowerCase()
  const recipient = (signing.recipient_status || '').toLowerCase()
  return status === 'completed' || status === 'declined' || recipient === 'signed' || recipient === 'declined'
}

function canarySignPortalUrl(route: Exclude<CanarySignRoute, { kind: 'exchange' }> | null) {
  if (route?.kind === 'unavailable') return '/portal?signing_link=unavailable'
  if (route && 'id' in route) {
    return `/portal?signing_request=${encodeURIComponent(route.id)}${route.kind === 'home' ? '&view=home' : ''}`
  }
  return '/portal'
}

function actionStatusBadgeClass(bucket: 'outstanding' | 'complete' | 'inactive', status: string): string {
  if (bucket === 'outstanding') return 'portalActionBadge portalActionBadge--outstanding'
  if (bucket === 'complete') return 'portalActionBadge portalActionBadge--complete'
  if (status === 'declined') return 'portalActionBadge portalActionBadge--declined'
  if (status === 'expired') return 'portalActionBadge portalActionBadge--expired'
  return 'portalActionBadge portalActionBadge--cancelled'
}

function actionStatusLabel(bucket: 'outstanding' | 'complete' | 'inactive', status: string): string {
  if (bucket === 'outstanding') return 'Outstanding'
  if (bucket === 'complete') return 'Complete'
  if (status === 'declined') return 'Declined'
  if (status === 'expired') return 'Expired'
  if (status === 'voided' || status === 'superseded') return 'Cancelled'
  return 'Inactive'
}

function actionKindLabel(item: PortalClientActionItemOut): string {
  if (item.badge?.trim()) return item.badge.trim()
  if (item.kind === 'quote') return 'Quote'
  if (item.kind === 'form') return 'Form'
  if (item.kind === 'canary_sign') return 'Sign'
  if (item.kind === 'docusign') return 'DocuSign'
  return item.kind
}

function actionKindBadgeClass(item: PortalClientActionItemOut): string {
  if (item.kind === 'quote') return 'portalActionBadge portalActionBadge--kindQuote'
  if (item.kind === 'form') return 'portalActionBadge portalActionBadge--kindForm'
  if (item.kind === 'canary_sign') return 'portalActionBadge portalActionBadge--kindSign'
  if (item.kind === 'docusign') return 'portalActionBadge portalActionBadge--kindSign'
  return 'portalActionBadge portalActionBadge--neutral'
}

function actionOutcome(item: PortalClientActionItemOut): string {
  if (item.kind === 'quote' && item.status === 'accepted') return 'Quote accepted'
  if (item.kind === 'quote' && item.status === 'declined') return 'Quote declined'
  if (item.kind === 'form' && item.status === 'completed') return 'Form submitted'
  if ((item.kind === 'canary_sign' || item.kind === 'docusign') && ['signed', 'completed'].includes(item.status)) return 'Document signed'
  return ''
}

function quoteDeliveryFileUrl(deliveryId: string, download: boolean): string {
  const q = download ? '?download=1' : ''
  return apiUrl(`/portal/quote-deliveries/${encodeURIComponent(deliveryId)}/file${q}`)
}

function quoteExchangeTokenFromLocation(): string | null {
  const pathMatch = window.location.pathname.match(/^\/portal\/q\/([^/]+)$/i)
  if (pathMatch?.[1]) return pathMatch[1].trim()
  return new URLSearchParams(window.location.search).get('quote')?.trim() || null
}

function formExchangeTokenFromLocation(): string | null {
  const pathMatch = window.location.pathname.match(/^\/portal\/f\/([^/]+)$/i)
  if (pathMatch?.[1]) return pathMatch[1].trim()
  return new URLSearchParams(window.location.search).get('form')?.trim() || null
}

export default function PortalPage() {
  const [portalConfig, setPortalConfig] = useState<PortalBrandingConfig>(DEFAULT_PORTAL_CONFIG)
  const [signInMode, setSignInMode] = useState<SignInMode>('code')
  const [accessCode, setAccessCode] = useState('')
  const [resetEmail, setResetEmail] = useState('')
  const [resetVerifyCode, setResetVerifyCode] = useState('')
  const [resetCodeSent, setResetCodeSent] = useState(false)
  const [sessionToken, setSessionToken] = useState(() => getStoredPortalToken())
  const [verifiedSessionToken, setVerifiedSessionToken] = useState('')
  const [contactName, setContactName] = useState('')
  const [contactId, setContactId] = useState<string | null>(null)
  const [recoveryNeeded, setRecoveryNeeded] = useState(false)
  const [sessionUnavailable, setSessionUnavailable] = useState(false)
  const draft = useRef<PortalDraft | null>(null)
  const recoveryForm = useRef<string | null>(null)
  const sessionEpoch = useRef(0)
  const currentToken = useRef(sessionToken)
  currentToken.current = sessionToken
  const captureSession = useCallback((token: string) => {
    const epoch = sessionEpoch.current
    return () => epoch === sessionEpoch.current && token === currentToken.current
  }, [])
  const sessionFetch = useCallback(<T,>(path: string, opts: RequestInit & { portalToken: string; json?: unknown }) => {
    const isCurrent = captureSession(opts.portalToken)
    if (!isCurrent()) return Promise.reject(new Error('Superseded portal request'))
    return portalFetch<T>(path, { ...opts, isCurrent })
  }, [captureSession])
  useEffect(() => {
    const expired = (event: Event) => {
      const detail = (event as CustomEvent<{token: string; message: string}>).detail
      if (detail.token !== currentToken.current) return
      setRecoveryNeeded(true)
      setErr(detail.message)
    }
    window.addEventListener('portal-session-expired', expired)
    return () => window.removeEventListener('portal-session-expired', expired)
  }, [])
  const [grants, setGrants] = useState<PortalGrantSummaryOut[]>([])
  const [portalView, setPortalView] = useState(() => readPortalView(window.location.search))
  const portalViewRef = useRef(portalView)
  const [focusCaseId, setActiveCaseId] = useState<string | null>(null)
  const activeCaseId = 'caseId' in portalView ? portalView.caseId : portalView.kind === 'home' ? focusCaseId : null
  const activeGrantId = portalView.kind === 'folder' ? portalView.grantId : null
  const browseSubfolder = portalView.kind === 'folder' ? portalView.subfolder : ''
  const [browse, setBrowse] = useState<PortalBrowseOut | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [uploadBusy, setUploadBusy] = useState(false)
  const [folderLoading, setFolderLoading] = useState(false)
  const [previewExchangeBusy, setPreviewExchangeBusy] = useState(false)
  const [invitation, setInvitation] = useState(() => {
    if (readCanarySignRoute() || new URLSearchParams(window.location.search).has('preview_exchange')) return null
    const form = formExchangeTokenFromLocation()
    const quote = quoteExchangeTokenFromLocation()
    return form ? { kind: 'form' as const, token: form } : quote ? { kind: 'quote' as const, token: quote } : null
  })
  const [invitationRetry, setInvitationRetry] = useState(0)
  const [invitationError, setInvitationError] = useState(false)
  const [canaryRoute, setCanaryRoute] = useState(readCanarySignRoute)
  const currentCanaryRoute = useRef(canaryRoute)
  const canaryExchangeBusy = canaryRoute?.kind === 'exchange'
  const [canaryRetry, setCanaryRetry] = useState(0)
  const [canaryIssue, setCanaryIssue] = useState<'unavailable' | 'retry' | null>(null)
  const [loadedQuote, setQuoteDelivery] = useState<PortalQuoteDeliveryViewOut | null>(null)
  const activeQuoteId = portalView.kind === 'quote' ? portalView.id : null
  const quoteDelivery = activeQuoteId && loadedQuote?.id === activeQuoteId ? loadedQuote : null
  const [quoteLoadFailed, setQuoteLoadFailed] = useState(false)
  const [quoteLoadRetry, setQuoteLoadRetry] = useState(0)
  const activeFormId = portalView.kind === 'form' ? portalView.id : null
  const [allPendingForms, setAllPendingForms] = useState<PortalFormPendingOut[]>([])
  const [pendingQuoteDeliveries, setPendingQuoteDeliveries] = useState<PortalQuoteDeliveryViewOut[]>([])
  const [clientActions, setClientActions] = useState<PortalClientActionsOut | null>(null)
  const [portalItemsReady, setPortalItemsReady] = useState(false)
  const [outstandingOpen, setOutstandingOpen] = useState(true)
  const [completeOpen, setCompleteOpen] = useState(false)
  const [inactiveOpen, setInactiveOpen] = useState(false)
  const [canaryResult, setCanaryResult] = useState<{ token: string; signing: PortalCanarySignOut } | null>(null)
  const canaryResultRef = useRef(canaryResult)
  const activeCanarySign = canaryRoute?.kind === 'request' &&
    canaryResult?.token === sessionToken && canaryResult.signing.id === canaryRoute.id
    ? canaryResult.signing : null
  const [previewFocusCaseId, setPreviewFocusCaseId] = useState<string | null>(null)
  const [staffPreviewSession, setStaffPreviewSession] = useState(false)
  const [portalAudience, setPortalAudience] = useState<'client' | 'exchange'>('client')
  const matterHeading = useRef<HTMLHeadingElement>(null)

  const isRenderedSessionCurrent = captureSession(sessionToken)

  const applyPortalView = useCallback((view: PortalView) => {
    portalViewRef.current = view
    setPortalView(view)
    setErr(null)
    setInfo(null)
    setQuoteLoadFailed(false)
    setBrowse(null)
  }, [])

  const navigatePortal = useCallback((view: PortalView, mode: 'push' | 'replace' = 'push') => {
    const preview = new URLSearchParams(window.location.search).get('staff_preview') === '1'
    const url = portalViewUrl(view, preview)
    if (mode === 'push' && `${window.location.pathname}${window.location.search}` !== url) {
      window.history.pushState({ portalPrevious: window.location.pathname + window.location.search }, '', url)
    } else if (mode === 'replace') {
      window.history.replaceState(null, '', url)
    }
    if (view.kind === 'home') setActiveCaseId(null)
    applyPortalView(view)
  }, [applyPortalView])

  function returnToPortalView(view: PortalView) {
    const preview = new URLSearchParams(window.location.search).get('staff_preview') === '1'
    if (window.history.state?.portalPrevious === portalViewUrl(view, preview)) window.history.back()
    else navigatePortal(view, 'replace')
  }

  const updateCanaryResult = useCallback((token: string, signing: PortalCanarySignOut) => {
    const result = { token, signing }
    canaryResultRef.current = result
    setCanaryResult(result)
  }, [])

  const setCanaryLocation = useCallback((route: CanarySignRoute | null) => {
    const previous = canaryResultRef.current
    currentCanaryRoute.current = route
    const sameRequest = Boolean(previous && route && 'id' in route && previous.signing.id === route.id)
    if (!sameRequest) {
      canaryResultRef.current = null
      setCanaryResult(null)
    }
    setCanaryIssue(null)
    setCanaryRoute(route)
  }, [])

  const navigateCanary = useCallback((
    route: Exclude<CanarySignRoute, { kind: 'exchange' }> | null,
    fromActions = false,
  ) => {
    const url = canarySignPortalUrl(route)
    if (fromActions) window.history.pushState({ canaryFromActions: true }, '', url)
    else window.history.replaceState(null, '', url)
    setCanaryLocation(route)
  }, [setCanaryLocation])

  useEffect(() => {
    const onPopState = () => {
      setInvitation(null)
      setInvitationError(false)
      setActiveCaseId(null)
      setCanaryLocation(readCanarySignRoute())
      applyPortalView(readPortalView(window.location.search))
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [applyPortalView, setCanaryLocation])

  const matterGroups = useMemo(
    () => buildMatterGroups(grants, allPendingForms, pendingQuoteDeliveries, clientActions),
    [grants, allPendingForms, pendingQuoteDeliveries, clientActions],
  )
  const activeMatter = useMemo(
    () => matterGroups.find((m) => m.caseId === activeCaseId) ?? null,
    [matterGroups, activeCaseId],
  )
  const activeGrant = useMemo(() => grants.find((g) => g.id === activeGrantId) ?? null, [grants, activeGrantId])

  useEffect(() => {
    if (portalView.kind === 'matter' && activeMatter && verifiedSessionToken === sessionToken && !canaryRoute) {
      matterHeading.current?.focus({ preventScroll: true })
    }
  }, [portalView.kind, activeMatter?.caseId, verifiedSessionToken, sessionToken, canaryRoute])

  const mattersNeedingAttention = useMemo(
    () => matterGroups.filter((m) => outstandingCountForCase(clientActions, m.caseId) > 0),
    [matterGroups, clientActions],
  )
  const otherMatters = useMemo(
    () => matterGroups.filter((m) => outstandingCountForCase(clientActions, m.caseId) === 0),
    [matterGroups, clientActions],
  )

  const staffPreview = useMemo(() => {
    if (typeof window === 'undefined') return staffPreviewSession
    if (staffPreviewSession) return true
    return new URLSearchParams(window.location.search).get('staff_preview') === '1'
  }, [staffPreviewSession])

  const loadConfig = useCallback(async () => {
    try {
      const cfg = await portalFetch<PortalBrandingConfig>('/portal/config')
      setPortalConfig({
        firm_name: cfg.firm_name?.trim() ?? '',
        portal_title: cfg.portal_title?.trim() || DEFAULT_PORTAL_CONFIG.portal_title,
        portal_logo_url: cfg.portal_logo_url ?? null,
        portal_logo_enabled: cfg.portal_logo_enabled !== false,
        portal_background_color: cfg.portal_background_color ?? null,
        portal_background_url: cfg.portal_background_url ?? null,
        portal_font_color: cfg.portal_font_color ?? null,
        portal_background_on_signed_in: cfg.portal_background_on_signed_in !== false,
      })
    } catch {
      /* optional */
    }
  }, [])

  useEffect(() => {
    document.title = portalConfig.portal_title
  }, [portalConfig.portal_title])

  useEffect(() => {
    if (readCanarySignRoute()) return
    const params = new URLSearchParams(window.location.search)
    const exchange = params.get('preview_exchange')?.trim()
    if (!exchange) return
    const authEpoch = sessionEpoch.current
    void (async () => {
      setPreviewExchangeBusy(true)
      setErr(null)
      try {
        const out = await portalFetch<PortalAuthOut>('/portal/auth/preview-exchange', {
          method: 'POST',
          isCurrent: () => authEpoch === sessionEpoch.current,
          json: { exchange_token: exchange },
        })
        if (authEpoch !== sessionEpoch.current) return
        sessionEpoch.current += 1
        currentToken.current = out.session_token
        storePortalToken(out.session_token)
        setSessionToken(out.session_token)
        setContactName(out.contact_name)
        setGrants(out.grants)
        setStaffPreviewSession(Boolean(out.staff_preview))
        if (out.focus_case_id) {
          setPreviewFocusCaseId(out.focus_case_id)
          setActiveCaseId(out.focus_case_id)
          setBrowse(null)
        }
        params.delete('preview_exchange')
        const qs = params.toString()
        window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`)
      } catch (e: unknown) {
        if (authEpoch !== sessionEpoch.current) return
        sessionEpoch.current += 1
        currentToken.current = ''
        storePortalToken('')
        setSessionToken('')
        setErr((e as { message?: string }).message ?? 'Preview link expired or invalid')
      } finally {
        setPreviewExchangeBusy(false)
      }
    })()
  }, [])

  useEffect(() => {
    if (!invitation) return
    const authEpoch = sessionEpoch.current
    let disposed = false
    const isCurrent = () => !disposed && authEpoch === sessionEpoch.current
    void (async () => {
      try {
        const { kind, token } = invitation
        const out = await portalFetch<PortalFormExchangeOut | PortalQuoteExchangeOut>(`/portal/${kind}-exchange`, {
          method: 'POST',
          portalToken: '',
          isCurrent,
          json: { exchange_token: token },
        })
        if (!isCurrent()) return
        const item = 'form' in out ? out.form : out.quote
        sessionEpoch.current += 1
        setBusy(false)
        setUploadBusy(false)
        setRecoveryNeeded(false)
        setSessionUnavailable(false)
        setPreviewFocusCaseId(null)
        setStaffPreviewSession(false)
        if (out.contact_id) clearPortalFormDrafts(out.contact_id)
        setContactId(out.contact_id ?? null)
        if (draft.current?.contactId !== out.contact_id) draft.current = null
        recoveryForm.current = null
        setAllPendingForms([])
        setPendingQuoteDeliveries([])
        setClientActions(null)
        currentToken.current = out.session_token
        storePortalToken(out.session_token)
        setSessionToken(out.session_token)
        setVerifiedSessionToken(out.session_token)
        setPortalAudience('client')
        setContactName(out.contact_name)
        setGrants(out.grants)
        setQuoteDelivery('quote' in out ? out.quote : null)
        navigatePortal({ kind, id: item.id, caseId: item.case_id ?? null }, 'replace')
        setInvitation(null)
      } catch (e: unknown) {
        if (!isCurrent()) return
        if (e instanceof PortalRequestError && [400, 401, 403, 404, 410, 422].includes(e.status)) {
          navigatePortal({ kind: 'unavailable', item: invitation.kind }, 'replace')
          setInvitation(null)
        } else {
          setInvitationError(true)
        }
      }
    })()
    return () => { disposed = true }
  }, [invitation, invitationRetry, navigatePortal])

  useEffect(() => {
    if (canaryRoute?.kind !== 'exchange') return
    const authEpoch = sessionEpoch.current
    let disposed = false
    const isCurrent = () => !disposed && authEpoch === sessionEpoch.current && currentCanaryRoute.current === canaryRoute
    void (async () => {
      try {
        const out = await portalFetch<PortalCanarySignExchangeOut>('/portal/canary-sign-exchange', {
          method: 'POST',
          portalToken: '',
          isCurrent,
          json: { sign_token: canaryRoute.token },
        })
        if (!isCurrent()) return
        sessionEpoch.current += 1
        setBusy(false)
        setErr(null)
        setInfo(null)
        setRecoveryNeeded(false)
        setSessionUnavailable(false)
        setContactId(null)
        setStaffPreviewSession(false)
        setPreviewFocusCaseId(null)
        setPortalAudience('client')
        draft.current = null
        recoveryForm.current = null
        setAllPendingForms([])
        setPendingQuoteDeliveries([])
        setClientActions(null)
        setQuoteDelivery(null)
        setActiveCaseId(null)
        applyPortalView({ kind: 'home' })
        currentToken.current = out.session_token
        storePortalToken(out.session_token)
        setSessionToken(out.session_token)
        setContactName(out.contact_name)
        setGrants(out.grants)
        navigateCanary({ kind: 'request', id: out.signing.id })
        setVerifiedSessionToken(out.session_token)
        updateCanaryResult(out.session_token, out.signing)
      } catch (e: unknown) {
        if (!isCurrent()) return
        if (e instanceof PortalRequestError && [400, 401, 403, 404, 410, 422].includes(e.status)) {
          navigateCanary({ kind: 'unavailable' })
        } else {
          setCanaryIssue('retry')
        }
      }
    })()
    return () => { disposed = true }
  }, [applyPortalView, canaryRoute, canaryRetry, navigateCanary, updateCanaryResult])

  useEffect(() => {
    if (canaryRoute?.kind !== 'request' || !sessionToken) return
    const sessionIsCurrent = captureSession(sessionToken)
    let disposed = false
    const isCurrent = () => !disposed && sessionIsCurrent() && currentCanaryRoute.current === canaryRoute
    void portalFetch<PortalCanarySignOut>(`/portal/canary-sign/${encodeURIComponent(canaryRoute.id)}`, {
      portalToken: sessionToken,
      isCurrent,
      cache: 'no-store',
    }).then((signing) => {
      if (!isCurrent()) return
      updateCanaryResult(sessionToken, signing)
      if (window.history.state?.canaryFromActions && signing.case_id) setActiveCaseId(signing.case_id)
    }).catch((e: unknown) => {
      if (!isCurrent()) return
      setCanaryIssue(e instanceof PortalRequestError && [400, 401, 403, 404, 410, 422].includes(e.status)
        ? 'unavailable' : 'retry')
    })
    return () => { disposed = true }
  }, [canaryRoute, canaryRetry, captureSession, sessionToken, updateCanaryResult])

  const refreshSession = useCallback(async (token: string) => {
    const isCurrent = captureSession(token)
    if (!isCurrent()) return
    const sess = await sessionFetch<PortalSessionOut>('/portal/session', { portalToken: token })
    if (!isCurrent()) return sess
    if (sess.contact_id) clearPortalFormDrafts(sess.contact_id)
    setVerifiedSessionToken(token)
    setContactId(sess.contact_id ?? null)
    setSessionUnavailable(false)
    setContactName(sess.contact_name)
    setGrants(sess.grants)
    setStaffPreviewSession(Boolean(sess.staff_preview))
    setPortalAudience(sess.audience === 'exchange' ? 'exchange' : 'client')
    if (sess.focus_case_id) setActiveCaseId(sess.focus_case_id)
    return sess
  }, [captureSession, sessionFetch])

  const isRevokedGrantError = useCallback((message: string) => {
    const msg = message.toLowerCase()
    return msg.includes('not found') || msg.includes('no longer available')
  }, [])

  useEffect(() => {
    if (!activeQuoteId || !sessionToken || verifiedSessionToken !== sessionToken || recoveryNeeded) return
    let active = true
    const isCurrent = captureSession(sessionToken)
    void sessionFetch<PortalQuoteDeliveryViewOut>(
      `/portal/quote-deliveries/${encodeURIComponent(activeQuoteId)}`, { portalToken: sessionToken, cache: 'no-store' },
    ).then((quote) => {
      if (active && isCurrent()) setQuoteDelivery(quote)
    }).catch(() => {
      if (active && isCurrent()) setQuoteLoadFailed(true)
    })
    return () => { active = false }
  }, [activeQuoteId, captureSession, quoteLoadRetry, recoveryNeeded, sessionFetch, sessionToken, verifiedSessionToken])

  const loadBrowse = useCallback(async (grantId: string, subfolder: string, token: string) => {
    const thisSession = captureSession(token)
    const isCurrent = () => {
      const current = portalViewRef.current
      return thisSession() && current.kind === 'folder' && current.grantId === grantId && current.subfolder === subfolder
    }
    if (!isCurrent()) return
    const q = subfolder ? `?subfolder=${encodeURIComponent(subfolder)}` : ''
    const data = await sessionFetch<PortalBrowseOut>(`/portal/grants/${encodeURIComponent(grantId)}/browse${q}`, { portalToken: token })
    if (!isCurrent()) return
    setBrowse(data)
    // Mark this visit so the next session clears folder "new" badges.
    try {
      await sessionFetch(`/portal/grants/${grantId}/viewed`, { method: 'POST', portalToken: token })
    } catch {
      if (!isCurrent()) return
      /* non-fatal */
    }
  }, [captureSession, sessionFetch])

  useEffect(() => {
    if (!activeGrantId || !sessionToken || !browse?.files.some((f) => f.scan_state === 'pending' || (f.scan_state === 'error' && (f.scan_attempts ?? 0) < 3))) return
    const timer = window.setInterval(() => { void loadBrowse(activeGrantId, browseSubfolder, sessionToken).catch(() => {}) }, 3000)
    return () => window.clearInterval(timer)
  }, [activeGrantId, sessionToken, browseSubfolder, browse, loadBrowse])


  const loadPendingForms = useCallback(async (token: string) => {
    const isCurrent = captureSession(token)
    if (!isCurrent()) return
    try {
      const rows = await sessionFetch<PortalFormPendingOut[]>('/portal/forms', { portalToken: token })
      if (!isCurrent()) return
      setAllPendingForms(Array.isArray(rows) ? rows : [])
    } catch {
      if (!isCurrent()) return
      setAllPendingForms([])
    }
  }, [captureSession, sessionFetch])

  const loadPendingQuotes = useCallback(async (token: string) => {
    const isCurrent = captureSession(token)
    if (!isCurrent()) return
    try {
      const rows = await sessionFetch<PortalQuoteDeliveryViewOut[]>('/portal/quote-deliveries', { portalToken: token })
      if (!isCurrent()) return
      setPendingQuoteDeliveries(Array.isArray(rows) ? rows : [])
    } catch {
      if (!isCurrent()) return
      setPendingQuoteDeliveries([])
    }
  }, [captureSession, sessionFetch])

  const loadClientActions = useCallback(async (token: string) => {
    const isCurrent = captureSession(token)
    if (!isCurrent()) return
    try {
      const data = await sessionFetch<PortalClientActionsOut>('/portal/client-actions', { portalToken: token })
      if (!isCurrent()) return
      setClientActions(data)
    } catch {
      if (!isCurrent()) return
      setClientActions(null)
    }
  }, [captureSession, sessionFetch])

  useEffect(() => {
    const token = sessionToken.trim()
    setPortalItemsReady(false)
    if (!token || previewExchangeBusy || invitation || canaryExchangeBusy) return
    if (portalAudience === 'exchange') {
      setAllPendingForms([])
      setPendingQuoteDeliveries([])
      setClientActions(null)
      setPortalItemsReady(true)
      return
    }
    let active = true
    void Promise.all([loadPendingForms(token), loadPendingQuotes(token), loadClientActions(token)]).then(() => {
      if (active) setPortalItemsReady(true)
    })
    return () => { active = false }
  }, [
    sessionToken,
    portalAudience,
    loadPendingForms,
    loadPendingQuotes,
    loadClientActions,
    previewExchangeBusy,
    invitation,
    canaryExchangeBusy,
  ])

  useEffect(() => {
    if (readCanarySignRoute()) return
    const params = new URLSearchParams(window.location.search)
    const signToken = params.get('sign')?.trim()
    if (!signToken) return
    window.location.href = apiUrl(`/docusign/sign/${encodeURIComponent(signToken)}`)
  }, [])

  useEffect(() => {
    if (readCanarySignRoute()) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('signing') === 'complete') {
      setInfo('Thank you - your signature has been submitted.')
      params.delete('signing')
      params.delete('token')
      const qs = params.toString()
      window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`)
    }
  }, [])

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  useEffect(() => {
    const token = sessionToken.trim()
    const isCurrent = captureSession(token)
    if (!token || previewExchangeBusy || invitation || canaryExchangeBusy) return
    void (async () => {
      setBusy(true)
      setErr(null)
      try {
        await refreshSession(token)
      } catch (e: unknown) {
        if (!isCurrent()) return
        setSessionUnavailable(!(e instanceof PortalRequestError && e.status === 401))
        setErr((e as { message?: string }).message ?? 'Could not check session. Please retry.')
      } finally {
        if (isCurrent()) setBusy(false)
      }
    })()
  }, [captureSession, sessionToken, refreshSession, previewExchangeBusy, invitation, canaryExchangeBusy])

  useEffect(() => {
    const token = sessionToken.trim()
    const isCurrent = captureSession(token)
    if (!token) return
    const refresh = () => {
      void refreshSession(token).catch((e: unknown) => {
        if (!isCurrent()) return
        setSessionUnavailable(!(e instanceof PortalRequestError && e.status === 401))
        setErr((e as Error).message || 'Could not check session. Please retry.')
      })
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [captureSession, sessionToken, refreshSession])

  useEffect(() => {
    const token = sessionToken.trim()
    if (!token || !activeCaseId || activeGrantId) return
    void refreshSession(token).catch(() => {})
  }, [sessionToken, activeCaseId, activeGrantId, refreshSession])

  useEffect(() => {
    const token = sessionToken.trim()
    const currentSession = captureSession(token)
    const isCurrent = () => {
      const view = portalViewRef.current
      return currentSession() && view.kind === 'folder' && view.grantId === activeGrantId && view.subfolder === browseSubfolder
    }
    if (!token || verifiedSessionToken !== token || !activeGrantId) return
    setFolderLoading(true)
    void (async () => {
      try {
        await loadBrowse(activeGrantId, browseSubfolder, token)
      } catch (e: unknown) {
        if (!isCurrent()) return
        const msg = (e as { message?: string }).message ?? 'Could not load folder'
        if (isRevokedGrantError(msg)) {
          navigatePortal(activeCaseId ? { kind: 'matter', caseId: activeCaseId } : { kind: 'home' }, 'replace')
          try {
            await refreshSession(token)
          } catch {
            /* session refresh may sign out if no grants remain */
          }
          if (!currentSession()) return
          setInfo('This shared folder is no longer available.')
        } else {
          setErr(msg)
        }
      } finally {
        if (isCurrent()) setFolderLoading(false)
      }
    })()
  }, [activeCaseId, activeGrantId, browseSubfolder, captureSession, isRevokedGrantError, loadBrowse, navigatePortal, refreshSession, sessionToken, verifiedSessionToken])

  async function signInWithCode(e: React.FormEvent) {
    e.preventDefault()
    let authEpoch = sessionEpoch.current
    setBusy(true)
    setErr(null)
    setInfo(null)
    try {
      const out = await portalFetch<PortalAuthOut>('/portal/auth', {
        method: 'POST',
        json: { access_code: accessCode },
      })
      if (authEpoch !== sessionEpoch.current) return
      const verified = await portalFetch<PortalSessionOut>('/portal/session', { portalToken: out.session_token })
      if (authEpoch !== sessionEpoch.current) return
      let resumeId: string | null = null
      if (recoveryForm.current && draft.current && verified.contact_id &&
          verified.contact_id === draft.current.contactId && !verified.staff_preview && verified.audience !== 'exchange') {
        try {
          const form = await portalFetch<{contact_id: string; status: string}>(`/portal/forms/${recoveryForm.current}`, { portalToken: out.session_token })
          if (form.contact_id === verified.contact_id && form.status === 'pending') resumeId = recoveryForm.current
        } catch (error: unknown) {
          // Permission loss is definitive; an outage is not. Keep the draft hidden
          // until a subsequent sign-in can verify this same client's form access.
          if (!(error instanceof PortalRequestError && [403, 404, 410].includes(error.status))) {
            throw new Error('Could not verify form access. Your unsent draft is still held in this tab. Sign in again to retry.')
          }
        }
      }
      if (authEpoch !== sessionEpoch.current) return
      if (verified.contact_id) clearPortalFormDrafts(verified.contact_id)
      if (!resumeId) draft.current = null
      recoveryForm.current = null
      setContactId(verified.contact_id ?? null)
      setRecoveryNeeded(false)
      setSessionUnavailable(false)
      sessionEpoch.current += 1
      authEpoch = sessionEpoch.current
      currentToken.current = out.session_token
      storePortalToken(out.session_token)
      setSessionToken(out.session_token)
      setVerifiedSessionToken(out.session_token)
      setContactName(out.contact_name)
      setGrants(out.grants)
      setStaffPreviewSession(Boolean(out.staff_preview))
      setPortalAudience(out.audience === 'exchange' ? 'exchange' : 'client')
      setActiveCaseId(out.focus_case_id || null)
      if (resumeId && activeFormId !== resumeId) {
        navigatePortal({ kind: 'form', id: resumeId, caseId: activeCaseId }, 'replace')
      }
      setAccessCode('')
    } catch (e: unknown) {
      if (authEpoch !== sessionEpoch.current) return
      setErr((e as { message?: string }).message ?? 'Sign-in failed')
    } finally {
      if (authEpoch === sessionEpoch.current) setBusy(false)
    }
  }

  async function requestCodeReset(e: React.FormEvent) {
    e.preventDefault()
    const authEpoch = sessionEpoch.current
    setBusy(true)
    setErr(null)
    setInfo(null)
    try {
      await portalFetch('/portal/auth/request-code-reset', {
        method: 'POST',
        json: { email: resetEmail.trim() },
      })
      if (authEpoch !== sessionEpoch.current) return
      setResetCodeSent(true)
      setInfo('If this e-mail has portal access, a verification code has been sent.')
    } catch (e: unknown) {
      if (authEpoch !== sessionEpoch.current) return
      setErr((e as { message?: string }).message ?? 'Could not send verification code')
    } finally {
      if (authEpoch === sessionEpoch.current) setBusy(false)
    }
  }

  async function confirmCodeReset(e: React.FormEvent) {
    e.preventDefault()
    const authEpoch = sessionEpoch.current
    setBusy(true)
    setErr(null)
    setInfo(null)
    try {
      const out = await portalFetch<{ access_code: string; contact_name: string }>(
        '/portal/auth/confirm-code-reset',
        {
          method: 'POST',
          json: { email: resetEmail.trim(), code: resetVerifyCode.trim() },
        },
      )
      if (authEpoch !== sessionEpoch.current) return
      setAccessCode(out.access_code)
      setResetVerifyCode('')
      setResetCodeSent(false)
      setSignInMode('code')
      setInfo(
        out.contact_name
          ? `A new access code for ${out.contact_name} is ready below (and was e-mailed). Sign in to continue.`
          : 'A new access code is ready below (and was e-mailed). Sign in to continue.',
      )
    } catch (e: unknown) {
      if (authEpoch !== sessionEpoch.current) return
      setErr((e as { message?: string }).message ?? 'Could not reset access code')
    } finally {
      if (authEpoch === sessionEpoch.current) setBusy(false)
    }
  }

  function beginRecovery() {
    const retainedDraft = draft.current
    const retainedForm = activeFormId
    resetPortalSession(true)
    draft.current = retainedDraft
    recoveryForm.current = retainedForm
    setSignInMode('code')
    setInfo('Sign in to resume. Your unsent form is held only in this tab until your access is checked.')
  }

  function signOut() {
    resetPortalSession(false)
  }

  function resetPortalSession(keepDrafts: boolean) {
    if (!keepDrafts) clearPortalFormDrafts()
    if (currentCanaryRoute.current) navigateCanary(null)
    if (!keepDrafts) navigatePortal({ kind: 'home' }, 'replace')
    setInvitation(null)
    setInvitationError(false)
    sessionEpoch.current += 1
    setBusy(false)
    setErr(null)
    setInfo(null)
    setVerifiedSessionToken('')
    setUploadBusy(false)
    setSessionUnavailable(false)
    setPreviewFocusCaseId(null)
    setStaffPreviewSession(false)
    setPortalAudience('client')
    draft.current = null
    recoveryForm.current = null
    setRecoveryNeeded(false)
    setContactId(null)
    currentToken.current = ''
    storePortalToken('')
    setSessionToken('')
    setContactName('')
    setGrants([])
    setActiveCaseId(null)
    setQuoteDelivery(null)
    setAllPendingForms([])
    setPendingQuoteDeliveries([])
    setClientActions(null)
    setOutstandingOpen(true)
    setCompleteOpen(false)
    setInactiveOpen(false)
  }

  async function downloadQuoteFile() {
    if (!quoteDelivery) return false
    const token = sessionToken.trim()
    const isCurrent = captureSession(token)
    if (!token) return false
    const url = quoteDeliveryFileUrl(quoteDelivery.id, true)
    const headers = new Headers()
    applyAuthHeaders(headers, token)
    const res = await fetch(url, { headers })
    if (!isCurrent()) return false
    if (!res.ok) {
      const detail = await res.text()
      if (!isCurrent()) return false
      throw portalRequestError(res.status, formatApiErrorDetail(detail, res.statusText), token)
    }
    const blob = await res.blob()
    const view = portalViewRef.current
    if (!isCurrent() || view.kind !== 'quote' || view.id !== quoteDelivery.id) return false
    const obj = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = obj
    a.download = quoteDelivery.original_filename
    a.click()
    URL.revokeObjectURL(obj)
    return true
  }

  async function respondToApproval(
    deliveryId: string,
    accepted: boolean,
    declineReason: string | null = null,
  ) {
    const token = sessionToken.trim()
    const isCurrent = captureSession(token)
    if (!token) return null
    const out = await sessionFetch<PortalQuoteDeliveryViewOut>(
      `/portal/quote-deliveries/${encodeURIComponent(deliveryId)}/respond`,
      { method: 'POST', portalToken: token, json: { accepted, decline_reason: accepted ? null : declineReason } },
    )
    if (!isCurrent()) return null
    void loadPendingQuotes(token)
    void loadClientActions(token)
    const view = portalViewRef.current
    if (view.kind !== 'quote' || view.id !== deliveryId) return null
    setQuoteDelivery(out)
    return out
  }

  async function uploadFiles(filesToUpload: File[], onProgress: (completed: number) => void) {
    if (!filesToUpload.length || !activeGrantId || !activeGrant?.can_upload) return
    const token = sessionToken.trim()
    const isCurrent = captureSession(token)
    if (!token) return
    setUploadBusy(true)
    setErr(null)
    const folder = uploadFolderForGrant(activeGrant, browseSubfolder)
    const origin = portalViewRef.current
    let uploaded = 0
    try {
      for (const file of filesToUpload) {
        const fd = new FormData()
        fd.append('upload', file)
        fd.append('folder', folder)
        const headers = new Headers()
        applyAuthHeaders(headers, token)
        const res = await fetch(apiUrl(`/portal/grants/${activeGrantId}/files`), { method: 'POST', headers, body: fd })
        if (!isCurrent()) return
        if (!res.ok) {
          const text = await res.text()
          if (!isCurrent()) return
          let parsed: unknown = text
          try {
            parsed = JSON.parse(text)
          } catch {
            /* keep text */
          }
          throw portalRequestError(res.status, formatApiErrorDetail(parsed, res.statusText), token)
        }
        uploaded++
        if (portalViewRef.current === origin) onProgress(uploaded)
      }
      if (portalViewRef.current === origin) {
        await loadBrowse(activeGrantId, browseSubfolder, token).catch(() => {
          if (isCurrent() && portalViewRef.current === origin) setErr('Files uploaded. Reopen this folder if the file list has not updated.')
        })
      }
      if (isCurrent() && portalViewRef.current === origin) return { uploaded }
    } catch (e: unknown) {
      if (!isCurrent()) return
      if (portalViewRef.current === origin) {
        const detail = (e as { message?: string }).message ?? 'Upload failed'
        if (uploaded) void loadBrowse(activeGrantId, browseSubfolder, token).catch(() => {})
        return { uploaded, error: detail }
      }
    } finally {
      if (isCurrent()) setUploadBusy(false)
    }
  }

  async function fetchFileBlob(file: PortalFileOut, download: boolean): Promise<Blob> {
    const token = sessionToken.trim()
    const isCurrent = captureSession(token)
    if (!token || !activeGrantId) throw new Error('Not signed in')
    const q = download ? '?download=1' : ''
    const url = apiUrl(`/portal/grants/${activeGrantId}/files/${file.id}${q}`)
    const headers = new Headers()
    applyAuthHeaders(headers, token)
    const res = await fetch(url, { headers })
    if (!isCurrent()) throw new Error('Superseded portal request')
    if (!res.ok) {
      const text = await res.text()
      if (!isCurrent()) throw new Error('Superseded portal request')
      let parsed: unknown = text
      try {
        parsed = JSON.parse(text)
      } catch {
        /* keep text */
      }
      throw portalRequestError(res.status, formatApiErrorDetail(parsed, res.statusText), token)
    }
    const blob = await res.blob()
    if (!isCurrent()) throw new Error('Superseded portal request')
    return blob
  }

  async function openFile(file: PortalFileOut) {
    const isCurrent = captureSession(sessionToken)
    const token = sessionToken.trim()
    if (!token || !activeGrantId) return
    setErr(null)
    // Open during the actual user gesture, before fetching the short-lived URL.
    const opened = window.open('about:blank', '_blank')
    if (opened) opened.opener = null
    try {
      // Prefer a real navigation URL so the browser applies its normal content-type handling
      // (PDF viewer, image tab, etc.) instead of a blob: address bar.
      const minted = await sessionFetch<{ token: string }>(
        `/portal/grants/${activeGrantId}/files/${file.id}/open-token`,
        { method: 'POST', portalToken: token },
      )
      if (!isCurrent()) {
        opened?.close()
        return
      }
      const openUrl = browserAbsoluteApiUrl(
        apiUrl(
          `/portal/grants/${activeGrantId}/files/${file.id}/open?token=${encodeURIComponent(minted.token)}`,
        ),
      )
      if (opened && !opened.closed) opened.location.replace(openUrl)
      else if (!opened) {
        // Popup blocked - fall back to same-tab navigation.
        window.location.assign(openUrl)
      }
    } catch (e: unknown) {
      opened?.close()
      if (!isCurrent()) return
      setErr((e as { message?: string }).message ?? 'Could not open file')
    }
  }

  async function downloadFile(file: PortalFileOut) {
    const isCurrent = captureSession(sessionToken)
    setErr(null)
    try {
      const blob = await fetchFileBlob(file, true)
      if (!isCurrent()) return
      const obj = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = obj
      a.download = file.original_filename
      a.click()
      URL.revokeObjectURL(obj)
    } catch (e: unknown) {
      if (!isCurrent()) return
      setErr((e as { message?: string }).message ?? 'Download failed')
    }
  }

  async function downloadAllFiles() {
    const token = sessionToken.trim()
    const isCurrent = captureSession(token)
    if (!token || !activeGrantId) return
    setBusy(true)
    setErr(null)
    try {
      const url = apiUrl(`/portal/grants/${activeGrantId}/files/download-zip`)
      const headers = new Headers()
      applyAuthHeaders(headers, token)
      const res = await fetch(url, { headers })
      if (!isCurrent()) return
      if (!res.ok) {
        const text = await res.text()
        if (!isCurrent()) return
        let parsed: unknown = text
        try {
          parsed = JSON.parse(text)
        } catch {
          /* keep text */
        }
        throw portalRequestError(res.status, formatApiErrorDetail(parsed, res.statusText), token)
      }
      const blob = await res.blob()
      if (!isCurrent()) return
      const obj = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = obj
      a.download = `${portalGrantFolderLabel(activeGrant?.folder_label) ?? 'documents'}.zip`
      a.click()
      URL.revokeObjectURL(obj)
    } catch (e: unknown) {
      if (!isCurrent()) return
      setErr((e as { message?: string }).message ?? 'Download failed')
    } finally {
      if (isCurrent()) setBusy(false)
    }
  }

  function openGrant(grantId: string) {
    const grant = grants.find((g) => g.id === grantId)
    if (grant) navigatePortal({ kind: 'folder', grantId, caseId: grant.case_id, subfolder: '' })
  }

  async function openMatter(caseId: string) {
    const token = sessionToken.trim()
    const isCurrent = captureSession(token)
    let visibleGrants = grants
    if (token) {
      try {
        const sess = await refreshSession(token)
        if (!isCurrent() || !sess) return
        visibleGrants = sess.grants
      } catch {
        return
      }
    }
    const hasGrant = visibleGrants.some((g) => g.case_id === caseId)
    const hasForm = allPendingForms.some((f) => f.case_id === caseId)
    const hasQuote = pendingQuoteDeliveries.some((q) => q.case_id === caseId)
    const actionItems = [
      ...(clientActions?.outstanding ?? []),
      ...(clientActions?.complete ?? []),
      ...(clientActions?.inactive ?? []),
    ]
    const hasAction = actionItems.some((a) => a.case_id === caseId)
    if (!hasGrant && !hasForm && !hasQuote && !hasAction && caseId !== previewFocusCaseId) {
      setInfo('This matter is no longer available.')
      return
    }
    navigatePortal({ kind: 'matter', caseId })
    setOutstandingOpen(true)
    setCompleteOpen(false)
    setInactiveOpen(false)
  }

  async function backToAllMatters() {
    setPreviewFocusCaseId(null)
    returnToPortalView({ kind: 'home' })
    setOutstandingOpen(true)
    setCompleteOpen(false)
    setInactiveOpen(false)
  }

  async function backToFolderList() {
    returnToPortalView(activeCaseId ? { kind: 'matter', caseId: activeCaseId } : { kind: 'home' })
  }

  function navigateToSubfolder(name: string) {
    if (portalView.kind !== 'folder') return
    const next = browseSubfolder ? `${browseSubfolder}/${name}` : name
    navigatePortal({ ...portalView, subfolder: next })
  }

  function navigateBreadcrumb(index: number) {
    if (portalView.kind !== 'folder') return
    const crumbs = browse?.breadcrumb ?? []
    navigatePortal({ ...portalView, subfolder: crumbs.slice(0, index + 1).join('/') })
  }

  function rememberFinishedSigning(signing: PortalCanarySignOut) {
    if (!signingIsFinished(signing)) return
    setClientActions((current) => {
      if (!current) return current
      const item = current.outstanding.find((action) => action.kind === 'canary_sign' && action.id === signing.id)
      if (!item) return current
      const done = {
        ...item,
        status: signing.status || 'completed',
        occurred_at: signing.recipient_signed_at || signing.completed_at || item.occurred_at,
      }
      return {
        outstanding: current.outstanding.filter((action) => action !== item),
        complete: [done, ...current.complete.filter((action) => action.kind !== 'canary_sign' || action.id !== signing.id)],
        inactive: current.inactive,
      }
    })
    setCompleteOpen(true)
  }

  function backFromCanarySign(returnToRequest = true) {
    const signing = activeCanarySign
    const finished = signingIsFinished(signing)
    if (signing && finished) rememberFinishedSigning(signing)
    if (window.history.state?.canaryFromActions) {
      window.history.back()
      return
    }
    const hasPortalMatter = grants.length > 0 || matterGroups.some((matter) => matter.caseId === signing?.case_id)
    if (finished && signing && hasPortalMatter) {
      const caseId = signing.case_id || null
      navigateCanary(null)
      navigatePortal(caseId ? { kind: 'matter', caseId } : { kind: 'home' })
      setOutstandingOpen(true)
      setCompleteOpen(true)
      return
    }
    if (returnToRequest && currentCanaryRoute.current?.kind === 'request' && sessionToken && signing) {
      navigateCanary({ kind: 'home', id: currentCanaryRoute.current.id })
    } else {
      navigateCanary(null)
    }
  }

  if (canaryRoute) {
    const requestStatus = activeCanarySign?.status
    const amended = requestStatus === 'superseded' ||
      (requestStatus === 'voided' && /amend|supersed|replac/i.test(activeCanarySign?.status_detail || ''))
    const unavailable = canaryIssue === 'unavailable' || canaryRoute.kind === 'unavailable' ||
      (canaryRoute.kind !== 'exchange' && (!sessionToken || recoveryNeeded)) ||
      amended || requestStatus === 'voided' || requestStatus === 'expired'
    const showSigning = Boolean(activeCanarySign && !unavailable && verifiedSessionToken === sessionToken)
    const sessionLabel = sessionToken && verifiedSessionToken === sessionToken && !recoveryNeeded && contactName
      ? `Signed in as ${contactName}` : null
    const exitButton = sessionToken ? (
      <button type="button" className={showSigning ? 'btn portalSignOutBtn' : 'btn'} onClick={signOut}>Sign out</button>
    ) : null
    const isCurrent = () => isRenderedSessionCurrent() && currentCanaryRoute.current === canaryRoute
    return (
      <PortalLayout
        config={portalConfig}
        wide={showSigning}
        useCustomCanvas={!sessionToken || portalConfig.portal_background_on_signed_in !== false}
        subtitle={sessionLabel}
        headerActions={showSigning ? exitButton : null}
      >
        {unavailable ? (
          <section className="portalSignLinkMessage" aria-labelledby="canary-link-title">
            <h2 id="canary-link-title">
              {amended ? 'This signing request was replaced'
                : requestStatus === 'voided' ? 'This signing request was cancelled'
                : requestStatus === 'expired' ? 'This signing request has expired'
                : 'id' in canaryRoute && !sessionToken ? 'Open your signing email to continue'
                : 'This signing link is no longer available'}
            </h2>
            <p>Open the latest signing email from the sender. If you did not receive a new link or it still does not work, contact the sender for help.</p>
            <div className="portalSignControls">
              <button type="button" className="btn" onClick={() => backFromCanarySign(false)}>Back to portal</button>
              {exitButton}
            </div>
          </section>
        ) : canaryIssue === 'retry' || (canaryRoute.kind !== 'exchange' && sessionUnavailable && !showSigning) ? (
          <section className="portalSignLinkMessage">
            <h2>Could not open the signing request</h2>
            <p>Please try again. If the problem continues, contact the sender.</p>
            <div className="portalSignControls">
              <button type="button" className="btn primary" onClick={() => {
                setCanaryIssue(null)
                setCanaryRetry((value) => value + 1)
                if (sessionUnavailable && sessionToken) void refreshSession(sessionToken).catch(() => {})
              }}>Try again</button>
              <button type="button" className="btn" onClick={() => backFromCanarySign(false)}>Back to portal</button>
              {exitButton}
            </div>
          </section>
        ) : canaryRoute.kind === 'home' ? (
          <section className="portalSignLinkMessage">
            {(() => {
              const remembered = canaryResult?.token === sessionToken && canaryResult.signing.id === canaryRoute.id
                ? canaryResult.signing : null
              const finished = signingIsFinished(remembered)
              const declined = finished && (
                (remembered?.status || '').toLowerCase() === 'declined' ||
                (remembered?.recipient_status || '').toLowerCase() === 'declined'
              )
              return (
                <>
                  <h2>{declined ? 'Signing declined' : finished ? 'Signing complete' : 'Signing request'}</h2>
                  <p>
                    {declined
                      ? 'Your decline was recorded. You can open the request again if you need the details.'
                      : finished
                        ? 'Your signature has been recorded. You can open the request again to download the signed document.'
                        : 'This link opens a specific signing request. You can return to it while this session is active.'}
                  </p>
                  <div className="portalSignControls">
                    <button type="button" className="btn primary" onClick={() => navigateCanary({ kind: 'request', id: canaryRoute.id })}>
                      {declined ? 'View the request' : finished ? 'View the signed document' : 'Return to signing request'}
                    </button>
                    {exitButton}
                  </div>
                </>
              )
            })()}
          </section>
        ) : showSigning && activeCanarySign ? (
          <>
            {sessionUnavailable ? <div className="notice portalSignControls" role="status">
              Your session could not be checked. Your work has been kept in this tab.
              <button type="button" className="btn" onClick={() => void refreshSession(sessionToken).catch(() => {})}>
                Retry session check
              </button>
            </div> : null}
            <PortalCanarySignPanel
              key={`${sessionEpoch.current}:${activeCanarySign.id}:${activeCanarySign.recipient_id}`}
              signing={activeCanarySign}
              portalToken={sessionToken}
              previewMode={staffPreview}
              isSessionCurrent={isCurrent}
              onSigningUpdated={(next) => {
                if (!isCurrent() || next.id !== activeCanarySign.id || next.recipient_id !== activeCanarySign.recipient_id) return
                updateCanaryResult(sessionToken, next)
                if (signingIsFinished(next)) {
                  rememberFinishedSigning(next)
                  if (portalAudience === 'client') void loadClientActions(sessionToken)
                }
              }}
              onBack={() => backFromCanarySign()}
            />
          </>
        ) : <p className="muted portalSignLinkMessage" role="status">Opening signature…</p>}
      </PortalLayout>
    )
  }

  if (portalView.kind === 'unavailable' || (invitation && invitationError)) {
    const item = portalView.kind === 'unavailable' ? portalView.item : invitation?.kind
    const retry = Boolean(invitation && invitationError)
    return <PortalLayout config={portalConfig} wide={false} useCustomCanvas={!sessionToken || portalConfig.portal_background_on_signed_in !== false}>
      <section className="portalSignLinkMessage" aria-labelledby="portal-document-link-title">
        <h2 id="portal-document-link-title">
          {retry ? `Could not open the ${item}` : `This ${item} link is no longer available`}
        </h2>
        <p>{retry ? 'Please try again. If the problem continues, contact the sender.'
          : `Open the latest ${item} email from the sender. If you did not receive a new link or it still does not work, contact your solicitor.`}</p>
        <div className="portalSignControls">
          {retry && <button className="btn primary" type="button" onClick={() => {
            setInvitationError(false)
            setInvitationRetry((value) => value + 1)
          }}>Try again</button>}
          <button className="btn" type="button" onClick={() => {
            setInvitation(null)
            setInvitationError(false)
            navigatePortal({ kind: 'home' }, 'replace')
          }}>Back to portal</button>
        </div>
      </section>
    </PortalLayout>
  }

  if (previewExchangeBusy || invitation) {
    // Match destination chrome: avoid flashing login branding when signed-in canvas is off.
    const exchangeUsesCustomCanvas =
      !sessionToken || portalConfig.portal_background_on_signed_in !== false
    return (
      <PortalLayout config={portalConfig} wide={false} useCustomCanvas={exchangeUsesCustomCanvas}>
        <div className="muted" style={{ marginTop: 12 }}>
          {invitation?.kind === 'form'
              ? 'Opening form…'
              : invitation?.kind === 'quote'
                ? 'Opening quote…'
                : 'Opening preview…'}
        </div>
      </PortalLayout>
    )
  }

  if (!sessionToken) {
    return (
      <PortalLayout config={portalConfig} wide={false} subtitle="Sign in with your access code.">
        {staffPreview ? (
          <div className="notice portalStaffPreviewBanner">
            Staff preview - choose a contact from the matter Portal panel, or sign in manually with an access code.
          </div>
        ) : null}

        {signInMode === 'code' ? (
          <form className="stack portalSignInForm" style={{ marginTop: 16 }} onSubmit={(e) => void signInWithCode(e)}>
            <label className="stack" style={{ gap: 6 }}>
              <span>Access code</span>
              <input
                value={accessCode}
                onChange={(e) => setAccessCode(e.target.value)}
                autoComplete="off"
                autoFocus
                placeholder="XXXX-XXXX-XXXX"
                disabled={busy}
              />
            </label>
            <div className="portalSignInActions">
              <button type="submit" className="btn primary" disabled={busy || !accessCode.trim()}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  setSignInMode('reset')
                  setErr(null)
                  setInfo(null)
                  setResetCodeSent(false)
                  setResetVerifyCode('')
                }}
              >
                E-mail code
              </button>
            </div>
            {err ? <div className="error">{err}</div> : null}
            {info ? <div className="notice">{info}</div> : null}
          </form>
        ) : (
          <form
            className="stack portalSignInForm"
            style={{ marginTop: 16 }}
            onSubmit={(e) => void (resetCodeSent ? confirmCodeReset(e) : requestCodeReset(e))}
          >
            {!resetCodeSent ? (
              <label className="stack" style={{ gap: 6 }}>
                <span>E-mail address</span>
                <div className="portalSignInFieldRow">
                  <input
                    type="email"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    autoComplete="email"
                    autoFocus
                    disabled={busy}
                  />
                  <button type="submit" className="btn primary" disabled={busy || !resetEmail.trim()}>
                    {busy ? 'Sending…' : 'Send code'}
                  </button>
                </div>
              </label>
            ) : (
              <label className="stack" style={{ gap: 6 }}>
                <span>Verification code</span>
                <div className="portalSignInFieldRow">
                  <input
                    value={resetVerifyCode}
                    onChange={(e) => setResetVerifyCode(e.target.value)}
                    autoComplete="one-time-code"
                    autoFocus
                    placeholder="123456"
                    disabled={busy}
                  />
                  <button type="submit" className="btn primary" disabled={busy || !resetVerifyCode.trim()}>
                    {busy ? 'Resetting…' : 'Reset code'}
                  </button>
                </div>
              </label>
            )}
            {err ? <div className="error">{err}</div> : null}
            {info ? <div className="notice">{info}</div> : null}
            <button
              type="button"
              className="btnLink"
              disabled={busy}
              onClick={() => {
                if (resetCodeSent) {
                  setResetCodeSent(false)
                  setResetVerifyCode('')
                  setInfo(null)
                } else {
                  setSignInMode('code')
                  setErr(null)
                  setInfo(null)
                }
              }}
            >
              {resetCodeSent ? 'Use a different e-mail' : 'Back to sign in'}
            </button>
          </form>
        )}
      </PortalLayout>
    )
  }

  const scopedClientActions: PortalClientActionsOut | null = (() => {
    if (!clientActions || !activeCaseId || activeGrantId) return null
    const filter = (items: PortalClientActionItemOut[]) => items.filter((a) => a.case_id === activeCaseId)
    return {
      outstanding: filter(clientActions.outstanding),
      complete: filter(clientActions.complete),
      inactive: filter(clientActions.inactive),
    }
  })()

  const hasScopedActions = Boolean(
    scopedClientActions &&
      (scopedClientActions.outstanding.length > 0 ||
        scopedClientActions.complete.length > 0 ||
        scopedClientActions.inactive.length > 0),
  )

  function backToMatter(caseId = activeCaseId) {
    returnToPortalView(caseId ? { kind: 'matter', caseId } : { kind: 'home' })
  }

  async function openClientAction(item: PortalClientActionItemOut) {
    const token = sessionToken.trim()
    const isCurrent = captureSession(token)
    if (!token) return
    setErr(null)
    try {
      if (item.kind === 'quote') {
        setQuoteDelivery(null)
        navigatePortal({ kind: 'quote', id: item.id, caseId: item.case_id ?? null })
        return
      }
      if (item.kind === 'form') {
        navigatePortal({ kind: 'form', id: item.id, caseId: item.case_id ?? null })
        return
      }
      if (item.kind === 'canary_sign') {
        navigateCanary({ kind: 'request', id: item.id }, true)
        return
      }
      if (item.kind === 'docusign') {
        await startDocusignSigning({
          id: item.id,
          envelope_subject: item.title,
          status: item.status,
          can_sign: true,
          recipient_id: '',
          sign_token: '',
        })
        if (!isCurrent()) return
      }
    } catch (e: unknown) {
      if (!isCurrent()) return
      setErr((e as { message?: string }).message ?? 'Could not open action')
    } finally {
      if (isCurrent()) setBusy(false)
    }
  }

  function formatActionWhen(iso: string | null | undefined): string {
    if (!iso) return ''
    try {
      return new Date(iso).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    } catch {
      return iso
    }
  }

  function renderActionList(
    bucket: 'outstanding' | 'complete' | 'inactive',
    items: PortalClientActionItemOut[],
  ) {
    if (items.length === 0) return null
    return (
      <ul className="portalActionList">
        {items.map((item) => {
          const when = formatActionWhen(item.occurred_at)
          return (
            <li key={`${item.kind}:${item.id}`}>
              <button
                type="button"
                className="portalActionRow"
                disabled={busy}
                onClick={() => void openClientAction(item)}
              >
                <span className="portalActionRowMain">
                  {bucket !== 'outstanding' ? (
                    <span className={actionStatusBadgeClass(bucket, item.status)}>
                      {actionOutcome(item) || actionStatusLabel(bucket, item.status)}
                    </span>
                  ) : null}
                  <span className={actionKindBadgeClass(item)}>{actionKindLabel(item)}</span>
                  <span className="portalActionRowTitleBlock">
                    <span className="portalActionRowTitle">{item.title}</span>
                    {bucket === 'outstanding' ? (
                      <span className="muted portalActionRowWhen">Click here to complete</span>
                    ) : bucket === 'complete' && when ? (
                      <span className="muted portalActionRowWhen">Completed {when}</span>
                    ) : null}
                  </span>
                </span>
                <span className="portalRowChevron" aria-hidden>
                  ›
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    )
  }

  function renderMatterList(matters: MatterGroup[]) {
    if (matters.length === 0) return null
    return (
      <div className="list portalMatterList">
        {matters.map((m) => {
          const todo = outstandingCountForCase(clientActions, m.caseId)
          const newFiles = m.grants.reduce((n, g) => n + (g.new_file_count ?? 0), 0)
          return (
            <button
              key={m.caseId}
              type="button"
              className="listCard rowbtn portalMatterCard"
              onClick={() => void openMatter(m.caseId)}
            >
              <div className="portalMatterCardMain">
                <div className="listTitle portalMatterTitle">{m.caseTitle}</div>
                {todo > 0 ? (
                  <div className="muted portalMatterTodoLabel">
                    {todo === 1 ? '1 action needed' : `${todo} actions needed`}
                  </div>
                ) : null}
                {newFiles > 0 ? (
                  <div className="muted portalMatterNewLabel">
                    {newFiles === 1 ? '1 new shared file' : `${newFiles} new shared files`}
                  </div>
                ) : null}
              </div>
              {newFiles > 0 ? (
                <span className="portalNewBadge" title="New since last visit">
                  New
                </span>
              ) : null}
              <span className="portalRowChevron" aria-hidden>
                ›
              </span>
            </button>
          )
        })}
      </div>
    )
  }

  function renderActionSection(
    key: 'outstanding' | 'complete' | 'inactive',
    title: string,
    items: PortalClientActionItemOut[],
    open: boolean,
    setOpen: Dispatch<SetStateAction<boolean>>,
  ) {
    if (items.length === 0) return null
    return (
      <div className="portalActionSection">
        <button
          type="button"
          className="btnLink portalActionSectionToggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span aria-hidden className="portalActionSectionChevron">
            {open ? '▾' : '▸'}
          </span>
          <span className="portalActionSectionTitle">{title}</span>
          <span className="portalActionSectionCount">{items.length}</span>
        </button>
        {open ? <div className="portalActionSectionBody">{renderActionList(key, items)}</div> : null}
      </div>
    )
  }

  function renderYourActions() {
    if (!scopedClientActions || !hasScopedActions) return null
    return (
      <section className="portalSection">
        <h2 className="portalSectionHeading">Your actions</h2>
        <div className="portalSectionBody">
          {renderActionSection(
            'outstanding',
            'Outstanding',
            scopedClientActions.outstanding,
            outstandingOpen,
            setOutstandingOpen,
          )}
          {renderActionSection(
            'complete',
            'Complete',
            scopedClientActions.complete,
            completeOpen,
            setCompleteOpen,
          )}
          {renderActionSection(
            'inactive',
            'Inactive',
            scopedClientActions.inactive,
            inactiveOpen,
            setInactiveOpen,
          )}
        </div>
      </section>
    )
  }

  async function startDocusignSigning(item: PortalDocusignSigningOut) {
    const token = sessionToken.trim()
    if (!token) return
    setErr(null)
    setBusy(true)
    try {
      const out = await portalFetch<{ url: string }>(`/portal/signing-requests/${item.id}/start`, {
        method: 'POST',
        portalToken: token,
      })
      window.location.href = out.url
    } catch (e: unknown) {
      setErr((e as { message?: string }).message ?? 'Could not open DocuSign')
    } finally {
      setBusy(false)
    }
  }

  return (
    <PortalLayout
      config={portalConfig}
      // When false, signed-in view keeps Canary default chrome (login still uses custom colours).
      useCustomCanvas={portalConfig.portal_background_on_signed_in !== false}
      subtitle={recoveryNeeded ? "Session expired or access changed" : contactName ? `Signed in as ${contactName}` : null}
      headerActions={
        <>
          {portalAudience === 'client' && portalView.kind !== 'settings' && sessionToken && verifiedSessionToken === sessionToken && !recoveryNeeded ? (
            <button type="button" className="btn" onClick={() => navigatePortal({ kind: 'settings' })}>
              Notification settings
            </button>
          ) : null}
          <button type="button" className="btn portalSignOutBtn" onClick={signOut}>
            Sign out
          </button>
        </>
      }
    >
      {recoveryNeeded ? <div className="notice" role="alert">
        Your session expired or access changed. Sign in again to check access and resume your unsent form.
        <button type="button" className="btn primary" onClick={beginRecovery}>Sign in</button>
      </div> : sessionUnavailable ? <div className="notice" role="alert">
        Your session could not be checked. Your work and login have been kept.
        <button type="button" className="btn" onClick={() => {
          const isCurrent = captureSession(sessionToken)
          void refreshSession(sessionToken).then(() => { if (isCurrent()) setErr(null) }).catch((e: Error) => { if (isCurrent()) setErr(e.message) })
        }}>Retry</button>
      </div> : null}

        {err ? <div className="error" style={{ marginTop: 12 }}>{err}</div> : null}
        {info ? <div className="notice" style={{ marginTop: 12 }}>{info}</div> : null}

        {staffPreview ? (
          <div className="notice portalStaffPreviewBanner" style={{ marginTop: 12 }}>
            Staff preview - viewing as {contactName}. This is what this contact sees in the portal.
          </div>
        ) : null}

        {sessionToken !== verifiedSessionToken && !recoveryNeeded ? (
          <p role="status" className="portalSignLinkMessage">Checking your portal session…</p>
        ) : quoteDelivery ? (
          <PortalQuotePanel
            quote={quoteDelivery}
            portalToken={sessionToken}
            previewUrl={quoteDeliveryFileUrl(quoteDelivery.id, false)}
            sessionBlocked={recoveryNeeded}
            previewMode={staffPreview}
            onBack={() => backToMatter(quoteDelivery.case_id ?? activeCaseId)}
            onDownload={downloadQuoteFile}
            onRespond={(accepted, reason) => respondToApproval(quoteDelivery.id, accepted, reason)}
          />
        ) : activeQuoteId ? (
          <section className="portalSignLinkMessage">
            {quoteLoadFailed ? <>
              <h2>Could not open this quote</h2>
              <p>Try again or contact your solicitor if the quote is no longer available.</p>
              <button className="btn primary" type="button" onClick={() => {
                setQuoteLoadFailed(false)
                setQuoteLoadRetry((value) => value + 1)
              }}>Try again</button>
              <button className="btn" type="button" onClick={() => backToMatter()}>Back to matter</button>
            </> : <p role="status">Opening quote…</p>}
          </section>
        ) : activeFormId ? (
          <PortalFormFillPanel
            key={activeFormId}
            submissionId={activeFormId}
            portalToken={sessionToken}
            previewMode={staffPreview}
            sessionBlocked={recoveryNeeded}
            isSessionCurrent={isRenderedSessionCurrent}
            recoveryDraft={contactId && draft.current?.contactId === contactId ? draft.current : null}
            onDraftChange={(next) => { if (isRenderedSessionCurrent()) draft.current = next }}
            onBack={() => backToMatter()}
            backLabel={activeCaseId ? 'Back to matter' : 'Back to portal'}
            onSubmitted={() => {
              if (!isRenderedSessionCurrent()) return
              draft.current = null
              const token = sessionToken.trim()
              if (token) {
                void loadPendingForms(token)
                void loadClientActions(token)
                if (activeGrantId) void loadBrowse(activeGrantId, browseSubfolder, token)
              }
            }}
          />
        ) : portalView.kind === 'settings' ? (
          <PortalNotificationSettings
            portalToken={sessionToken}
            previewMode={staffPreview}
            isSessionCurrent={isRenderedSessionCurrent}
            onBack={() => void backToAllMatters()}
          />
        ) : !activeCaseId && !activeGrantId ? (
          <div className="portalPage">
            {matterGroups.length > 0 ? (
              <>
                {mattersNeedingAttention.length > 0 ? (
                  <section className="portalSection">
                    <h2 className="portalSectionHeading">Needs your attention</h2>
                    {renderMatterList(mattersNeedingAttention)}
                  </section>
                ) : null}
                {otherMatters.length > 0 ? (
                  <section className="portalSection">
                    <h2 className="portalSectionHeading">
                      {mattersNeedingAttention.length > 0 ? 'Other matters' : 'Your matters'}
                    </h2>
                    {renderMatterList(otherMatters)}
                  </section>
                ) : null}
              </>
            ) : !portalItemsReady ? (
              <p className="muted portalEmptyState" role="status">Loading your matters…</p>
            ) : (
              <div className="muted portalEmptyState">
                Nothing has been shared with you yet. When your solicitor shares documents, quotes, or forms, they will
                appear here.
              </div>
            )}
          </div>
        ) : activeCaseId && !activeGrantId && !activeMatter && activeCaseId !== previewFocusCaseId ? (
          <section className="portalSignLinkMessage" aria-labelledby="portal-matter-state">
            {portalItemsReady ? <>
              <h2 id="portal-matter-state">This matter is not available</h2>
              <p>If you expected to see it, contact your solicitor.</p>
              <button type="button" className="btn" onClick={() => void backToAllMatters()}>All matters</button>
            </> : <h2 id="portal-matter-state" role="status">Opening matter…</h2>}
          </section>
        ) : activeCaseId && !activeGrantId ? (
          <div className="portalPage">
            <header className="portalPageHeader">
              <button type="button" className="btn portalBackBtn" onClick={() => void backToAllMatters()}>
                ← All matters
              </button>
              <h2 ref={matterHeading} tabIndex={-1} className="portalPageTitle">{activeMatter?.caseTitle ?? 'Matter'}</h2>
            </header>
            {renderYourActions()}
            {activeMatter && activeMatter.grants.length > 0 ? (
              <section className="portalSection">
                <h2 className="portalSectionHeading">Folders</h2>
                <div className="list portalFolderList">
                  {activeMatter.grants.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      className="listCard rowbtn portalFolderCard"
                      onClick={() => openGrant(g.id)}
                    >
                      <span className="portalFolderIcon" aria-hidden>
                        📁
                      </span>
                      <div className="portalFolderCardMain">
                        <div className="listTitle">{portalGrantFolderLabel(g.folder_label)}</div>
                        <div className="muted portalFolderMeta">
                          {g.can_download ? 'View & download' : g.can_upload ? 'Upload only' : 'Access restricted'}
                          {g.can_upload ? ' · Upload allowed' : ''}
                          {(g.new_file_count ?? 0) > 0
                            ? ` · ${g.new_file_count === 1 ? '1 new file' : `${g.new_file_count} new files`}`
                            : ''}
                        </div>
                      </div>
                      {(g.new_file_count ?? 0) > 0 ? (
                        <span className="portalNewBadge" title="New since last visit">
                          New
                        </span>
                      ) : null}
                      <span className="portalRowChevron" aria-hidden>
                        ›
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            ) : !hasScopedActions ? (
              <div className="muted">No folders are shared for this matter.</div>
            ) : null}
          </div>
        ) : (
          <PortalSharedFolder
            key={`${sessionEpoch.current}:${activeGrantId}:${browseSubfolder}`}
            grant={activeGrant}
            grantId={activeGrantId!}
            subfolder={browseSubfolder}
            browse={browse}
            matterTitle={activeMatter?.caseTitle}
            busy={busy || folderLoading}
            uploadBusy={uploadBusy}
            onBackToFolders={backToFolderList}
            onNavigateToSubfolder={navigateToSubfolder}
            onNavigateBreadcrumb={navigateBreadcrumb}
            onOpenFile={openFile}
            onDownloadFile={downloadFile}
            onDownloadAll={downloadAllFiles}
            onUploadFiles={uploadFiles}
          />
        )}
    </PortalLayout>
  )
}
