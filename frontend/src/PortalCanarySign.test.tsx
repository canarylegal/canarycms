import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PortalCanarySignPanel } from './PortalCanarySignPanel'
import PortalPage from './PortalPage'
import type { CanarySignOverlayField } from './CanarySignPdfDocument'
import type { PortalCanarySignOut } from './types'

const { scrollToField, renderTypedSignature } = vi.hoisted(() => ({
  scrollToField: vi.fn(), renderTypedSignature: vi.fn((text: string, style: string) => Promise.resolve(
    text.includes('李') && style !== 'plain'
      ? { unavailable: 'characters' }
      : { mark: { image_b64: `typed-png-${style}-${text}`, width: 200, height: 50, mode: 'type', text } },
  )),
}))
vi.mock('./canarySignMarks', async (importOriginal) => ({
  ...await importOriginal<typeof import('./canarySignMarks')>(),
  renderTypedSignature,
}))
vi.mock('./CanarySignPdfDocument', () => ({
  CANARY_SIGN_SIGNER_PALETTE: [{ border: 'blue', fill: 'lightblue' }],
  fieldTypeLabel: (type: string) => type,
  formatUkDate: () => '04/12/2026',
  CanarySignPdfDocument: ({
    documentRef, onVisiblePageChange, overlays = [],
  }: {
    documentRef: { current: unknown }
    onVisiblePageChange: (page: number, total: number) => void
    overlays: CanarySignOverlayField[]
  }) => {
    documentRef.current = { pageCount: 2, scrollToField }
    return <>
      <button type="button" onClick={() => onVisiblePageChange(1, 2)}>Load PDF preview</button>
      {overlays.map((field) => field.signatureInk ? (
        <img key={field.id} alt={`${field.label}: ${field.unappliedPreview ? 'unapplied' : 'applied'}`}
          src={`data:image/png;base64,${field.signatureInk.image_b64}`} />
      ) : null)}
    </>
  },
}))
vi.mock('./PortalFormFillPanel', () => ({ PortalFormFillPanel: () => null }))
vi.mock('./PortalQuotePdfViewer', () => ({ PortalQuotePdfViewer: () => null }))

const signing: PortalCanarySignOut = {
  id: 'safe-request-id',
  subject: 'Review the agreement',
  status: 'pending',
  can_sign: true,
  recipient_id: 'recipient-one',
  recipient_name: 'Alex Lee',
  sign_token: 'secret-email-token',
  case_id: 'case-one',
  fields: [{
    id: 'signature', recipient_id: 'recipient-one', field_type: 'signature', label: 'Your signature',
    required: true, sort_order: 0, placement_mode: 'fixed', page: 2, x_pct: 10, y_pct: 40, w_pct: 26, h_pct: 5,
  }],
}
const receipt: PortalCanarySignOut = {
  ...signing, status: 'completed', can_sign: false, recipient_status: 'signed', has_signed_document: true, has_certificate: true,
}
const tokenKey = 'canary_portal_token'
const requestUrl = '/portal?signing_request=safe-request-id'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function mockPortal(handler: (path: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input, window.location.origin).pathname.replace(/^\/api/, '')
    const specific = handler(path, init)
    if (specific) return specific
    if (path === '/portal/session') return json({ contact_name: 'Alex Lee', contact_id: 'contact-one', grants: [] })
    if (path === '/portal/config') return json({ portal_title: 'Client Portal' })
    if (path === '/portal/client-actions') return json({ outstanding: [], complete: [], inactive: [] })
    if (path === '/portal/forms' || path === '/portal/quote-deliveries') return json([])
    throw new Error(`Unexpected fetch ${path}`)
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

beforeEach(() => {
  window.history.replaceState(null, '', '/portal')
  window.sessionStorage.clear()
  renderTypedSignature.mockClear()
  scrollToField.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Canary Sign portal links', () => {
  it('replaces the secret URL, reloads the authorized request, and reloads its receipt', async () => {
    let active = signing
    const mock = mockPortal((path, init) => {
      if (path === '/portal/canary-sign-exchange') {
        expect(new Headers(init?.headers).get('Authorization')).toBeNull()
        return json({ signing, session_token: 'signing-session', contact_name: 'Alex Lee', grants: [] })
      }
      if (path === '/portal/canary-sign/safe-request-id') {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer signing-session')
        return json(active)
      }
    })
    window.history.replaceState(null, '', `/portal/s/${signing.sign_token}`)
    const initial = render(<PortalPage />)
    expect(await screen.findByRole('heading', { name: signing.subject })).toBeVisible()
    expect(`${location.pathname}${location.search}`).toBe(requestUrl)
    expect(window.sessionStorage.getItem(tokenKey)).toBe('signing-session')
    initial.unmount()

    const reloaded = render(<PortalPage />)
    expect(await screen.findByRole('heading', { name: signing.subject })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Submit signature' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Signing checklist' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Your signing fields' })).not.toBeInTheDocument()
    reloaded.unmount()

    active = receipt
    render(<PortalPage />)
    expect(await screen.findByRole('heading', { name: 'Signing complete' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Download signed document' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Download completion certificate' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Document preview' })).not.toBeInTheDocument()
    expect(mock.mock.calls.filter(([url]) => url.endsWith('/canary-sign-exchange'))).toHaveLength(1)
  })

  it('shows instructions for a bad email link without clearing a separate portal session', async () => {
    window.sessionStorage.setItem(tokenKey, 'existing-session')
    window.history.replaceState(null, '', '/portal/s/old-token')
    mockPortal((path, init) => {
      if (path === '/portal/canary-sign-exchange') {
        expect(new Headers(init?.headers).get('Authorization')).toBeNull()
        return json({ detail: 'Invalid or expired signing link; request a new link' }, 401)
      }
    })
    const initial = render(<PortalPage />)
    expect(await screen.findByRole('heading', { name: 'This signing link is no longer available' })).toBeVisible()
    expect(screen.getByText(/Open the latest signing email/)).toBeVisible()
    expect(screen.queryByLabelText('Access code')).not.toBeInTheDocument()
    expect(window.location.href).not.toContain('old-token')
    expect(window.sessionStorage.getItem(tokenKey)).toBe('existing-session')
    initial.unmount()
    render(<PortalPage />)
    expect(await screen.findByText(/contact the sender for help/)).toBeVisible()
  })

  it('does not request a signing document without a session and handles amended requests', async () => {
    const mock = mockPortal((path) => path === '/portal/canary-sign/safe-request-id'
      ? json({ ...signing, can_sign: false, status: 'voided', status_detail: 'Superseded by amended request' }) : undefined)
    window.history.replaceState(null, '', requestUrl)
    const initial = render(<PortalPage />)
    expect(screen.getByRole('heading', { name: 'Open your signing email to continue' })).toBeVisible()
    expect(mock.mock.calls.some(([url]) => url.endsWith('/canary-sign/safe-request-id'))).toBe(false)
    initial.unmount()

    window.sessionStorage.setItem(tokenKey, 'client-session')
    render(<PortalPage />)
    expect(await screen.findByRole('heading', { name: 'This signing request was replaced' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Submit signature' })).not.toBeInTheDocument()
  })

  it('opens a signing request from its matter and returns there', async () => {
    window.sessionStorage.setItem(tokenKey, 'client-session')
    mockPortal((path) => {
      if (path === '/portal/canary-sign/safe-request-id') return json(signing)
      if (path === '/portal/client-actions') return json({
        outstanding: [{ kind: 'canary_sign', id: signing.id, title: signing.subject, status: 'pending',
          matter_label: 'Housing matter', case_id: signing.case_id }],
        complete: [], inactive: [],
      })
    })
    render(<PortalPage />)
    fireEvent.click(await screen.findByRole('button', { name: /Housing matter/ }))
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(signing.subject) }))
    expect(await screen.findByRole('heading', { name: signing.subject })).toBeVisible()
    expect(`${location.pathname}${location.search}`).toBe(requestUrl)
    fireEvent.click(screen.getByRole('button', { name: '← Back' }))
    expect(await screen.findByRole('heading', { name: 'Housing matter' })).toBeVisible()
    expect(location.search).toBe('?matter=case-one')
  })

  it('treats a finished signature as complete when the signer leaves it', async () => {
    mockPortal((path) => path === '/portal/canary-sign/safe-request-id' ? json(receipt) : undefined)
    window.history.replaceState(null, '', requestUrl)
    window.sessionStorage.setItem(tokenKey, 'signing-session')
    render(<PortalPage />)
    expect(await screen.findByRole('heading', { name: 'Signing complete' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '← Back' }))
    expect(await screen.findByRole('heading', { name: 'Signing complete' })).toBeVisible()
    expect(screen.getByText(/Your signature has been recorded/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'View the signed document' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Return to signing request' })).not.toBeInTheDocument()
    expect(screen.queryByText(/while this session is active/)).not.toBeInTheDocument()
  })

  it('returns a portal client to the matter with the signed request completed', async () => {
    mockPortal((path) => {
      if (path === '/portal/session') return json({
        contact_name: 'Alex Lee', contact_id: 'contact-one',
        grants: [{ id: 'grant-one', case_id: 'case-one', case_title: 'Housing matter', folder_path: '',
          folder_label: 'Documents', label: 'Documents', can_download: true, can_upload: false }],
      })
      if (path === '/portal/canary-sign/safe-request-id') return json(receipt)
      if (path === '/portal/client-actions') return json({
        outstanding: [],
        complete: [{ kind: 'canary_sign', id: signing.id, title: signing.subject, status: 'completed',
          matter_label: 'Housing matter', case_id: signing.case_id, occurred_at: '2026-12-05T00:20:00Z' }],
        inactive: [],
      })
    })
    window.history.replaceState(null, '', requestUrl)
    window.sessionStorage.setItem(tokenKey, 'client-session')
    render(<PortalPage />)
    expect(await screen.findByRole('heading', { name: 'Signing complete' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '← Back' }))
    expect(await screen.findByRole('heading', { name: 'Housing matter' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Return to signing request' })).not.toBeInTheDocument()
    expect(await screen.findByText('Document signed')).toBeVisible()
    expect(screen.queryByText('Click here to complete')).not.toBeInTheDocument()
    expect(screen.getByText(signing.subject)).toBeVisible()
  })

  it('returns to the scoped landing and discards a late response after sign-out', async () => {
    let finish!: (response: Response) => void
    let requestCount = 0
    mockPortal((path) => {
      if (path === '/portal/canary-sign/safe-request-id') {
        requestCount++
        return requestCount === 1 ? json(signing) : new Promise((resolve) => { finish = resolve })
      }
    })
    window.history.replaceState(null, '', requestUrl)
    window.sessionStorage.setItem(tokenKey, 'signing-session')
    render(<PortalPage />)
    expect(await screen.findByRole('heading', { name: signing.subject })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '← Back' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Return to signing request' }))
    await waitFor(() => expect(requestCount).toBe(2))
    // Navigate back into the scoped landing while the request is in flight.
    act(() => {
      window.history.replaceState(null, '', `${requestUrl}&view=home`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await act(async () => { finish(json(receipt)) })
    expect(screen.getByLabelText('Access code')).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Signing complete' })).not.toBeInTheDocument()
    expect(location.search).toBe('')
  })

  it('keeps entered signing fields mounted through a transient session check failure', async () => {
    let sessionUnavailable = false
    mockPortal((path) => {
      if (path === '/portal/canary-sign/safe-request-id') return json(signing)
      if (path === '/portal/session' && sessionUnavailable) return json({ detail: 'Please retry' }, 503)
    })
    window.history.replaceState(null, '', requestUrl)
    window.sessionStorage.setItem(tokenKey, 'signing-session')
    render(<PortalPage />)
    await useTypedSignature()
    sessionUnavailable = true
    act(() => window.dispatchEvent(new Event('focus')))
    expect(await screen.findByText(/Your work has been kept/)).toBeVisible()
    expect(screen.getByText('Your signature added (typed).')).toBeVisible()
    sessionUnavailable = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry session check' }))
    await waitFor(() => expect(screen.queryByText(/Your work has been kept/)).not.toBeInTheDocument())
    expect(screen.getByText('Your signature added (typed).')).toBeVisible()
  })
})

function pointer(canvas: HTMLElement, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  fireEvent(canvas, event)
}

async function useTypedSignature() {
  const use = await screen.findByRole('button', { name: 'Use typed signature' })
  await waitFor(() => expect(use).toBeEnabled())
  fireEvent.click(use)
}

describe('Canary Sign checklist and submission', () => {
  it('keeps Type and Draw buffers separate, uses smooth high-DPI strokes, and only replaces an applied mark explicitly', async () => {
    const ctx = {
      beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), clearRect: vi.fn(), setTransform: vi.fn(),
      quadraticCurveTo: vi.fn(), drawImage: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4)
        for (let x = 5; x < 12; x++) data[(3 * w + x) * 4 + 3] = 255
        return { data }
      }),
    }
    vi.stubGlobal('devicePixelRatio', 2)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 400, height: 140,
    } as DOMRect)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,visible-ink')
    const mock = mockPortal((path) => path.endsWith('/sign') ? json(receipt) : undefined)
    const updated = vi.fn()
    render(<PortalCanarySignPanel signing={signing} portalToken="session" onBack={vi.fn()}
      isSessionCurrent={() => true} onSigningUpdated={updated} />)

    expect(screen.getByLabelText('Name for signature')).toHaveValue('Alex Lee')
    fireEvent.change(screen.getByLabelText('Name for signature'), { target: { value: 'Alex Lee-Smith' } })
    await useTypedSignature()
    fireEvent.click(screen.getByRole('checkbox', { name: /agree to sign/ }))
    const submit = screen.getByRole('button', { name: 'Submit signature' })
    expect(submit).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    const useDrawing = screen.getByRole('button', { name: 'Use drawn signature' })
    expect(useDrawing).toBeDisabled()
    expect(submit).toBeEnabled()
    const canvas = screen.getByLabelText<HTMLCanvasElement>('Signature drawing area')
    expect(canvas.width).toBe(800)
    expect(canvas.height).toBe(280)
    pointer(canvas, 'pointerdown', 5, 10)
    pointer(canvas, 'pointerup', 5, 10)
    expect(useDrawing).toBeDisabled()
    expect(ctx.stroke).not.toHaveBeenCalled()
    pointer(canvas, 'pointerdown', 5, 10)
    pointer(canvas, 'pointermove', 60, 30)
    pointer(canvas, 'pointerup', 70, 32)
    expect(ctx.quadraticCurveTo).toHaveBeenCalled()
    expect(screen.getByAltText('Your signature: applied')).toHaveAttribute('src',
      'data:image/png;base64,typed-png-satisfy-Alex Lee-Smith')
    pointer(canvas, 'pointerdown', 5, 10)
    pointer(canvas, 'pointerup', 50, 20)
    fireEvent.click(screen.getByRole('button', { name: 'Undo last stroke' }))
    expect(useDrawing).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Type' }))
    expect(screen.getByLabelText('Name for signature')).toHaveValue('Alex Lee-Smith')
    fireEvent.click(screen.getByRole('button', { name: 'Draw' }))
    const useSavedDrawing = screen.getByRole('button', { name: 'Use drawn signature' })
    expect(useSavedDrawing).toBeEnabled()
    fireEvent.click(useSavedDrawing)
    expect(screen.getByAltText('Your signature: applied')).toHaveAttribute('src', 'data:image/png;base64,visible-ink')
    fireEvent.click(screen.getByRole('button', { name: 'Clear pad' }))
    expect(useSavedDrawing).toBeDisabled()
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    await waitFor(() => expect(updated).toHaveBeenCalledWith(receipt))
    expect(JSON.parse(String(mock.mock.calls.at(-1)?.[1]?.body)).field_values.signature)
      .toEqual({ mode: 'draw', image_b64: 'visible-ink' })
  })

  it('skips unavailable styles and submits the identical selected preview', async () => {
    const signer = { ...signing, recipient_name: '李 Éléonore de la Cruz-Smith' }
    const mock = mockPortal((path) => path.endsWith('/sign') ? json(receipt) : undefined)
    const onSigningUpdated = vi.fn()
    render(<PortalCanarySignPanel signing={signer} portalToken="session" onBack={vi.fn()}
      isSessionCurrent={() => true} onSigningUpdated={onSigningUpdated} />)

    expect(await screen.findByAltText('Typed signature preview')).toHaveAttribute('src',
      'data:image/png;base64,typed-png-plain-李 Éléonore de la Cruz-Smith')
    expect(screen.getByRole('button', { name: 'Next signature style' })).toBeDisabled()
    const preview = screen.getByAltText('Typed signature preview').getAttribute('src')
    expect(preview).toBe('data:image/png;base64,typed-png-plain-李 Éléonore de la Cruz-Smith')
    expect(screen.queryByText(/Your signature added/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Signing checklist' })).not.toBeInTheDocument()
    await useTypedSignature()
    expect(screen.getByAltText('Your signature: applied')).toHaveAttribute('src', preview)
    const renderCount = renderTypedSignature.mock.calls.length
    fireEvent.click(screen.getByRole('checkbox', { name: /agree to sign/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Submit signature' }))
    await waitFor(() => expect(onSigningUpdated).toHaveBeenCalledWith(receipt))
    const submission = JSON.parse(String(mock.mock.calls.at(-1)?.[1]?.body))
    expect(submission).toMatchObject({ consent: true, consent_version: 'england-wales-v1' })
    expect(submission.field_values.signature)
      .toEqual({ mode: 'type', text: signer.recipient_name, image_b64: preview?.split(',')[1] })
    expect(renderTypedSignature).toHaveBeenCalledTimes(renderCount)
  })

  it('prompts for the consent box instead of submitting without it', async () => {
    const mock = mockPortal((path) => path.endsWith('/sign') ? json(receipt) : undefined)
    render(<PortalCanarySignPanel signing={signing} portalToken="session" onBack={vi.fn()}
      isSessionCurrent={() => true} onSigningUpdated={vi.fn()} />)
    await useTypedSignature()
    const submit = screen.getByRole('button', { name: 'Submit signature' })
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    expect(await screen.findByRole('alert')).toHaveTextContent('Tick the box to confirm you agree to sign electronically.')
    expect(screen.getByRole('checkbox', { name: /agree to sign/ })).toHaveFocus()
    expect(mock.mock.calls.some(([url]) => String(url).endsWith('/sign'))).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: /agree to sign/ }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cycles unnamed signature previews in either direction', async () => {
    mockPortal()
    render(<PortalCanarySignPanel signing={signing} portalToken="session" onBack={vi.fn()}
      isSessionCurrent={() => true} onSigningUpdated={vi.fn()} />)
    const preview = await screen.findByAltText('Typed signature preview')
    const next = screen.getByRole('button', { name: 'Next signature style' })
    const previous = screen.getByRole('button', { name: 'Previous signature style' })
    await waitFor(() => expect(next).toBeEnabled())
    const first = preview.getAttribute('src')
    fireEvent.click(next)
    const second = preview.getAttribute('src')
    expect(second).not.toBe(first)
    fireEvent.click(next)
    expect(preview.getAttribute('src')).not.toBe(second)
    fireEvent.click(next)
    expect(preview).toHaveAttribute('src', first)
    fireEvent.click(previous)
    expect(preview.getAttribute('src')).not.toBe(first)
    expect(screen.queryByText(/Satisfy|Great Vibes/)).not.toBeInTheDocument()
  })

  it('reuses an applied mark only when explicitly selected for another field of the same kind', async () => {
    const source = signing.fields![0]
    const extraFields = {
      ...signing,
      fields: [
        source,
        { ...source, id: 'second', label: 'Second signature', y_pct: 50, sort_order: 1 },
        { ...source, id: 'initials', label: 'Your initials', field_type: 'initials', y_pct: 60, sort_order: 2 },
        { ...source, id: 'other', label: 'Other signer', recipient_id: 'other-recipient', y_pct: 70, sort_order: 3 },
      ],
    }
    render(<PortalCanarySignPanel signing={extraFields} portalToken="session" onBack={vi.fn()}
      isSessionCurrent={() => true} onSigningUpdated={vi.fn()} />)
    await useTypedSignature()
    const original = screen.getByAltText('Your signature: applied').getAttribute('src')
    expect(screen.getByText('1 of 3 required signing fields ready')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Your initials' }))
    expect(screen.getByLabelText('Letters for initials')).toHaveValue('AL')
    expect(screen.queryByRole('button', { name: /again/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit Other signer' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Second signature' }))
    fireEvent.click(screen.getByRole('button', { name: 'Use this signature again' }))
    expect(screen.getByAltText('Second signature: applied')).toHaveAttribute('src', original)
    expect(screen.getByText('2 of 3 required signing fields ready')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Remove applied signature' }))
    expect(screen.queryByAltText('Second signature: applied')).not.toBeInTheDocument()
    expect(screen.getByAltText('Your signature: applied')).toHaveAttribute('src', original)
  })

  it('jumps to a PDF field and saves answers without handing them off or losing signing progress', async () => {
    const form: PortalCanarySignOut = {
      ...signing,
      has_fillable_form: true,
      form_locked: true,
      can_edit_form: true,
      form_lock_held_by_me: true,
      form_fields: [{ name: 'city', label: 'City', field_type: 'text', page: 1, x_pct: 10, y_pct: 10,
        w_pct: 30, h_pct: 5, required: false, options: [] }],
    }
    const saved = { ...form, form_responses: { city: 'Oxford' } }
    const updated = vi.fn()
    const mock = mockPortal((path) => path.endsWith('/form/responses') ? json(saved) : undefined)
    const panel = (data: PortalCanarySignOut) => <PortalCanarySignPanel signing={data} portalToken="session"
      isSessionCurrent={() => true} onBack={vi.fn()} onSigningUpdated={updated} />
    const { rerender } = render(panel(form))
    fireEvent.click(screen.getByRole('button', { name: 'Load PDF preview' }))
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Oxford' } })
    await useTypedSignature()
    await waitFor(() => expect(scrollToField).toHaveBeenCalledWith('signature'))
    fireEvent.click(screen.getByRole('button', { name: 'Save answers' }))
    await waitFor(() => expect(updated).toHaveBeenCalledWith(saved))
    rerender(panel(saved))
    expect(screen.getByText(/Answers saved/)).toBeVisible()
    expect(screen.getByText('Your signature added (typed).')).toBeVisible()
    expect(mock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(mock.mock.calls[0][1]?.body))).toEqual({ responses: { city: 'Oxford' } })
    const handoff = screen.getByRole('button', { name: 'Sign and hand off answers' })
    expect(handoff).toBeEnabled()
    fireEvent.click(handoff)
    expect(screen.getByRole('alert')).toHaveTextContent('Tick the box to confirm you agree to sign electronically.')
    expect(updated).toHaveBeenCalledTimes(1)
  })
})
