import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { apiFetch } from './api'
import { useDialogs } from './DialogProvider'
import { SupportTicketModal } from './SupportTicketModal'

export type SupportAction = {
  id: string; label: string; type: 'email' | 'link'; category: 'support' | 'bug'
  recipient?: string | null; url?: string | null
}
export type SupportConfig = {
  state: 'available' | 'unavailable' | 'unconfigured'
  provider: string; contact?: { email?: string | null; phone?: string | null; url?: string | null } | null
  actions: SupportAction[]; revision: string; message?: string
}

export function FirmSupportMenu({ token, expanded }: { token?: string | null; expanded: boolean }) {
  const [config, setConfig] = useState<SupportConfig | null>(null)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [ticket, setTicket] = useState<{ action: SupportAction; config: SupportConfig } | null>(null)
  const [position, setPosition] = useState({ top: 8, left: 8 })
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const request = useRef(0)
  const { alert } = useDialogs()
  const refresh = useCallback(async () => {
    if (!token) return
    const sequence = ++request.current
    setLoading(true)
    try {
      const next = await apiFetch<SupportConfig>('/support/config', { token, cache: 'no-store' })
      if (sequence === request.current) setConfig(next)
    } catch {
      // Never offer actions from a response that could no longer be verified.
      if (sequence === request.current) setConfig(previous => previous?.contact ? {
        ...previous, state: 'unavailable', actions: [], revision: '',
        message: 'Support options could not be checked. Contact your provider directly or try again.',
      } : null)
    } finally {
      if (sequence === request.current) setLoading(false)
    }
  }, [token])
  const invalidate = useCallback(() => { ++request.current }, [])
  useEffect(() => {
    void refresh()
    const focus = () => { void refresh() }
    window.addEventListener('focus', focus)
    return () => { invalidate(); window.removeEventListener('focus', focus) }
  }, [refresh, invalidate])
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const anchor = button.current?.getBoundingClientRect()
      const menu = panel.current?.getBoundingClientRect()
      if (!anchor || !menu) return
      setPosition({ left: Math.max(8, Math.min(anchor.right + 8, window.innerWidth - menu.width - 8)),
        top: Math.max(8, Math.min(anchor.bottom - menu.height, window.innerHeight - menu.height - 8)) })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open, config, loading, expanded])
  useEffect(() => {
    if (!open) return
    panel.current?.focus()
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !button.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); button.current?.focus() }
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  const visible = config && config.state !== 'unconfigured'
  return <>
    {visible && <div className="appSidebarSupportWrap">
      <button ref={button} type="button" className="appSidebarSignOut appSidebarSupport" aria-label="Support"
        aria-expanded={open} aria-controls="firm-support-options" title={expanded ? undefined : 'Support'}
        onClick={() => { if (!open) void refresh(); setOpen(!open) }}>
        <svg className="appSidebarSignOutIcon" width={16} height={16} viewBox="0 0 24 24" fill="none" aria-hidden>
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
          <path d="M9.5 9.5a2.5 2.5 0 114 2c-.7.5-1.5 1-1.5 2v.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <circle cx="12" cy="17" r="1" fill="currentColor" />
        </svg>
        <span className="appSidebarSignOutLabel">Support</span>
      </button>
      {open && createPortal(<div id="firm-support-options" ref={panel} tabIndex={-1} role="region" aria-label="Support options"
        className="appSidebarSupportMenu firmSupportMenu" style={position}>
        <strong>{config.provider}</strong>
        {config.contact?.email && <a href={`mailto:${config.contact.email}`}>{config.contact.email}</a>}
        {config.contact?.phone && <a href={`tel:${config.contact.phone}`}>{config.contact.phone}</a>}
        {config.contact?.url && <a href={config.contact.url} target="_blank" rel="noopener noreferrer">Support website ↗</a>}
        {loading ? <p role="status">Checking support options…</p> : config.state === 'available' ? config.actions.map(action =>
          action.type === 'link' ? <a className="appSidebarSupportMenuItem" key={action.id} href={action.url!} target="_blank" rel="noopener noreferrer">{action.label} ↗</a> :
          <button type="button" className="appSidebarSupportMenuItem" key={action.id}
            onClick={() => { setTicket({ action, config }); setOpen(false) }}>{action.label}</button>
        ) : <><p role="status">{config.message}</p><button type="button" className="btn" onClick={() => void refresh()}>Retry</button></>}
      </div>, document.body)}
    </div>}
    {ticket && <SupportTicketModal open action={ticket.action} provider={ticket.config.provider} revision={ticket.config.revision}
      token={token ?? undefined} onClose={() => { setTicket(null); button.current?.focus() }}
      onSubmitted={() => { void alert(`Your message has been sent to ${ticket.config.provider}.`, 'Sent') }} />}
  </>
}
