import { documentRequest } from './documentRequests'
import { apiUrl, applyAuthHeaders } from '../api'
import type { CaseContactOut, FileSummary } from '../types'
import { penceGb } from './financeTotals'

export function fileDocOwnerLabel(f: FileSummary): string {
  return f.owner_initials ?? f.owner_display_name ?? f.owner_email ?? '-'
}

/** Abort same-origin file GETs so a stuck server/proxy cannot leave the UI on “Loading” indefinitely. */
export const CASE_FILE_FETCH_MS = 90_000

export function caseAuthHeaders(token: string): Headers {
  const h = new Headers()
  applyAuthHeaders(h, String(token ?? '').trim())
  return h
}

export async function fetchCaseFileResponse(caseId: string, fileId: string, token: string): Promise<Response> {
  const ctrl = new AbortController()
  const tid = window.setTimeout(() => ctrl.abort(), CASE_FILE_FETCH_MS)
  try {
    return await fetch(apiUrl(`/cases/${caseId}/files/${fileId}`), {
      headers: caseAuthHeaders(token),
      signal: ctrl.signal,
    })
  } finally {
    clearTimeout(tid)
  }
}

export function fetchTimedOutMessage(e: unknown): string | null {
  const err = e as { name?: string }
  return err?.name === 'AbortError' ? 'Request timed out - try again or use Download.' : null
}

/** Preview only: cap the raw MIME bytes so large messages cannot freeze the preview. */
export const EML_PREVIEW_STREAM_CAP = 768 * 1024

/** A binary string for the MIME parser, not decoded text. WHATWG's ISO-8859-1
 * decoder maps some bytes through Windows-1252 and cannot round-trip MIME bytes.
 */
function emlByteString(bytes: Uint8Array): string {
  let raw = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return raw
}

export async function fetchEmlTextForPreview(caseId: string, fileId: string, token: string): Promise<string> {
  return documentRequest(`/cases/${caseId}/files/${fileId}`, token, async (res) => {
    if (!res.body) {
      return emlByteString(new Uint8Array(await res.arrayBuffer()).subarray(0, EML_PREVIEW_STREAM_CAP))
    }
    const reader = res.body.getReader()
    let out = ''
    try {
      while (out.length < EML_PREVIEW_STREAM_CAP) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) out += emlByteString(value.subarray(0, EML_PREVIEW_STREAM_CAP - out.length))
      }
      return out
    } finally {
      await reader.cancel()
    }
  })
}

export function ledgerSignedGb(p: number): string {
  if (p === 0) return penceGb(0)
  return p < 0 ? `-${penceGb(-p)}` : penceGb(p)
}

export const CLIENT_TYPE_SLUG = 'client'
export const LAWYERS_TYPE_SLUG = 'lawyers'

export function isClientMatterContact(c: CaseContactOut) {
  return (c.matter_contact_type || '').trim().toLowerCase() === CLIENT_TYPE_SLUG
}
