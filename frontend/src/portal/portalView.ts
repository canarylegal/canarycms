export type PortalView =
  | { kind: 'home' }
  | { kind: 'settings' }
  | { kind: 'matter'; caseId: string }
  | { kind: 'folder'; caseId: string; grantId: string; subfolder: string }
  | { kind: 'form' | 'quote'; caseId: string | null; id: string }
  | { kind: 'unavailable'; item: 'form' | 'quote' }

export function readPortalView(search: string): PortalView {
  const params = new URLSearchParams(search)
  const caseId = params.get('matter') || null
  const formId = params.get('form_request')
  const quoteId = params.get('quote_request')
  const grantId = params.get('folder')
  const unavailable = params.get('unavailable')
  if (params.get('settings') === '1' && !formId && !quoteId && !grantId && !unavailable) return { kind: 'settings' }
  if (unavailable === 'form' || unavailable === 'quote') return { kind: 'unavailable', item: unavailable }
  if (formId) return { kind: 'form', id: formId, caseId }
  if (quoteId) return { kind: 'quote', id: quoteId, caseId }
  if (grantId && caseId) return { kind: 'folder', grantId, caseId, subfolder: params.get('subfolder') ?? '' }
  if (caseId) return { kind: 'matter', caseId }
  return { kind: 'home' }
}

export function portalViewUrl(view: PortalView, preview = false): string {
  const params = new URLSearchParams()
  if ('caseId' in view && view.caseId) params.set('matter', view.caseId)
  if (view.kind === 'folder') {
    params.set('folder', view.grantId)
    if (view.subfolder) params.set('subfolder', view.subfolder)
  }
  if (view.kind === 'form' || view.kind === 'quote') params.set(`${view.kind}_request`, view.id)
  if (view.kind === 'unavailable') params.set('unavailable', view.item)
  if (view.kind === 'settings') params.set('settings', '1')
  if (preview) params.set('staff_preview', '1')
  const query = params.toString()
  return query ? `/portal?${query}` : '/portal'
}
