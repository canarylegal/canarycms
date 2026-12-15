import { afterEach, expect, it, vi } from 'vitest'
import { TextDecoder, TextEncoder } from 'node:util'
import { fetchEmlTextForPreview, EML_PREVIEW_STREAM_CAP } from './caseDetailHelpers'
import { parseEmlForPreview } from './emlPreview'
import { documentRequest } from './documentRequests'
vi.mock('./documentRequests', () => ({ documentRequest: vi.fn() }))
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals() })
function respond(response: Response) {
  vi.stubGlobal('TextDecoder', TextDecoder)
  vi.mocked(documentRequest).mockImplementation(async (_path, _token, read) => read(response))
}
const sentence = 'The client’s fee is €100 — agreed.'
const message = 'Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n' + sentence
it('preserves UTF-8 MIME bytes even when characters span stream chunks', async () => {
  const bytes = new TextEncoder().encode(message)
  respond(new Response(new ReadableStream({start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
    controller.close()
  }})))
  expect(parseEmlForPreview(await fetchEmlTextForPreview('case','file','token')).bodyText).toBe(sentence)
})
it('preserves every byte, including Windows-1252 control-range mappings', async () => {
  const bytes = Uint8Array.from({length:256}, (_,i)=>i)
  respond(new Response(bytes))
  const raw = await fetchEmlTextForPreview('case','file','token')
  expect(Array.from(raw, ch=>ch.charCodeAt(0))).toEqual(Array.from(bytes))
})
it('uses raw bytes for a response without a readable stream', async () => {
  const bytes = new TextEncoder().encode(message)
  const response = new Response(bytes)
  Object.defineProperty(response, 'body', {value: null})
  respond(response)
  expect(parseEmlForPreview(await fetchEmlTextForPreview('case','file','token')).bodyText).toBe(sentence)
})
it('caps oversized chunks and cancels the preview stream', async () => {
  const cancel = vi.fn()
  respond(new Response(new ReadableStream({start(controller) {
    controller.enqueue(new Uint8Array(EML_PREVIEW_STREAM_CAP + 100).fill(65))
  },cancel})))
  expect((await fetchEmlTextForPreview('case','file','token')).length).toBe(EML_PREVIEW_STREAM_CAP)
  expect(cancel).toHaveBeenCalledOnce()
})
