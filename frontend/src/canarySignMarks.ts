export type SignatureStyleId = 'satisfy' | 'great-vibes' | 'plain'

export const SIGNATURE_STYLES = [
  { id: 'satisfy', family: 'CanarySign-Satisfy', file: 'Satisfy-Regular.ttf' },
  { id: 'great-vibes', family: 'CanarySign-Great-Vibes', file: 'GreatVibes-Regular.ttf' },
  { id: 'plain', family: 'system-ui, sans-serif', file: null },
] as const

export type SignatureRaster = { image_b64: string; width: number; height: number }
export type SignatureMark = SignatureRaster & { mode: 'type' | 'draw'; text?: string }
export const SIGNATURE_INK = '#0f172a'

/** Match the PDF stamp: fit, don't stretch; anchor the ink above the line. Units are PDF points. */
export function layoutSignatureInk(fieldWidth: number, fieldHeight: number, ink: Pick<SignatureRaster, 'width' | 'height'>) {
  if (fieldWidth <= 0 || fieldHeight <= 0 || ink.width <= 0 || ink.height <= 0) return null
  const left = Math.min(Math.max(2 / 3, fieldWidth / 28), fieldWidth / 4)
  const minTop = Math.max(2 / 3, fieldHeight / 20)
  const minBottom = Math.max(1, fieldHeight / 5)
  const insetScale = Math.min(1, fieldHeight / (2 * (minTop + minBottom)))
  const top = minTop * insetScale
  const bottom = minBottom * insetScale
  const width = fieldWidth - 2 * left
  const height = fieldHeight - top - bottom
  const scale = Math.min(width / ink.width, height / ink.height)
  return {
    left: left / fieldWidth,
    top: (fieldHeight - bottom - ink.height * scale) / fieldHeight,
    width: ink.width * scale / fieldWidth,
    height: ink.height * scale / fieldHeight,
  }
}

export function signatureInkBounds(pixels: Uint8ClampedArray, width: number, height: number) {
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0, i = 3; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (!pixels[i]) continue
      left = Math.min(x, left)
      top = Math.min(y, top)
      right = Math.max(x, right)
      bottom = Math.max(y, bottom)
    }
  }
  return right < left ? null : { left, top, width: right - left + 1, height: bottom - top + 1 }
}

/** Encode the actual ink, without canvas margins or any part of the editor UI. */
export function captureSignatureInk(canvas: HTMLCanvasElement): SignatureRaster {
  const ctx = canvas.getContext('2d')
  if (!ctx || !canvas.width || !canvas.height) throw new Error('Signature canvas unavailable')
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const bounds = signatureInkBounds(data, canvas.width, canvas.height)
  if (!bounds) throw new Error('No visible signature')
  const cropped = document.createElement('canvas')
  const { left, top, width, height } = bounds
  cropped.width = width
  cropped.height = height
  const output = cropped.getContext('2d')
  if (!output) throw new Error('Signature canvas unavailable')
  output.drawImage(canvas, left, top, width, height, 0, 0, width, height)
  const image_b64 = /^data:image\/png;base64,(.+)$/.exec(cropped.toDataURL('image/png'))?.[1]
  if (!image_b64) throw new Error('Could not encode signature')
  return { image_b64, width, height }
}

const scriptFonts = new Map<string, Promise<(codePoint: number) => boolean>>()

/**
 * Canvas silently falls back per glyph. Read the bundled TrueType Unicode cmap
 * instead of letting a script option render a mix of unrelated fonts.
 */
export function scriptFontCoverage(bytes: ArrayBuffer): (codePoint: number) => boolean {
  const ttf = new DataView(bytes)
  const u16 = (offset: number) => ttf.getUint16(offset)
  const u32 = (offset: number) => ttf.getUint32(offset)
  const cmapEntry = Array.from({ length: u16(4) }, (_, index) => 12 + index * 16)
    .find((offset) => u32(offset) === 0x636d6170)
  if (cmapEntry == null) throw new Error('Signature font has no character map')
  const cmap = u32(cmapEntry + 8)
  const offsets = Array.from({ length: u16(cmap + 2) }, (_, index) => cmap + 4 + index * 8)
    .filter((offset) => u16(offset) === 0 || (u16(offset) === 3 && [1, 10].includes(u16(offset + 2))))
    .map((offset) => cmap + u32(offset + 4))
  const full = offsets.find((offset) => u16(offset) === 12)
  const bmp = offsets.find((offset) => u16(offset) === 4)
  if (full == null && bmp == null) throw new Error('Signature font has no supported character map')
  return (codePoint) => {
    if (full != null) {
      let low = 0
      let high = u32(full + 12) - 1
      while (low <= high) {
        const index = (low + high) >>> 1
        const group = full + 16 + 12 * index
        const start = u32(group)
        const end = u32(group + 4)
        if (codePoint < start) high = index - 1
        else if (codePoint > end) low = index + 1
        else return u32(group + 8) + codePoint - start !== 0
      }
    }
    if (bmp == null || codePoint >= 0xffff) return false
    const segments = u16(bmp + 6) / 2
    const ends = bmp + 14
    const starts = ends + 2 * segments + 2
    const deltas = starts + 2 * segments
    const ranges = deltas + 2 * segments
    for (let i = 0; i < segments * 2; i += 2) {
      if (codePoint > u16(ends + i)) continue
      const start = u16(starts + i)
      if (codePoint < start) return false
      const range = u16(ranges + i)
      const glyph = range ? u16(ranges + i + range + (codePoint - start) * 2) : codePoint
      return (!range || glyph !== 0) && ((glyph + u16(deltas + i)) & 0xffff) !== 0
    }
    return false
  }
}

function loadScriptFont(family: string, file: string) {
  let pending = scriptFonts.get(file)
  if (!pending) {
    pending = (async () => {
      const response = await fetch(`${import.meta.env.BASE_URL}canary-fonts/${file}`)
      if (!response.ok) throw new Error('Signature font could not load')
      const bytes = await response.arrayBuffer()
      const coverage = scriptFontCoverage(bytes)
      const face = await new FontFace(family, bytes).load()
      document.fonts.add(face)
      return coverage
    })().catch((error: unknown) => {
      scriptFonts.delete(file)
      throw error
    })
    scriptFonts.set(file, pending)
  }
  return pending
}

export type TypedSignatureOption =
  | { mark: SignatureMark; unavailable?: never }
  | { mark?: never; unavailable: 'characters' | 'render' }

export async function renderTypedSignature(text: string, styleId: SignatureStyleId): Promise<TypedSignatureOption> {
  const style = SIGNATURE_STYLES.find((option) => option.id === styleId)!
  const name = text.trim().normalize('NFC')
  try {
    if (!name) throw new Error('Name is required')
    if (style.file) {
      const supports = await loadScriptFont(style.family, style.file)
      if (Array.from(name).some((character) => !supports(character.codePointAt(0)!))) {
        return { unavailable: 'characters' }
      }
    }
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 220
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Signature canvas unavailable')
    ctx.fillStyle = SIGNATURE_INK
    const direction = document.createElement('span')
    direction.dir = 'auto'
    direction.textContent = name
    if (globalThis.CSS?.supports?.('selector(:dir(rtl))')) {
      ctx.direction = direction.matches(':dir(rtl)') ? 'rtl' : 'ltr'
    }
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    // Measure the actual ink including flourishes and descenders. Fit the full
    // string at one size without wrapping, splitting graphemes or squeezing it.
    const family = style.file ? `"${style.family}"` : style.family
    const margin = 4
    let size = 144
    ctx.font = `${size}px ${family}`
    let metrics = ctx.measureText(name)
    while (
      metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight > canvas.width - margin * 2 ||
      metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent > canvas.height - margin * 2
    ) {
      size *= Math.min(
        (canvas.width - margin * 2) / (metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight),
        (canvas.height - margin * 2) / (metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent),
        0.99,
      )
      if (size < 1) throw new Error('Name cannot fit')
      ctx.font = `${size}px ${family}`
      metrics = ctx.measureText(name)
    }
    ctx.fillText(name, margin + metrics.actualBoundingBoxLeft, margin + metrics.actualBoundingBoxAscent)
    return { mark: { ...captureSignatureInk(canvas), text: text.trim(), mode: 'type' } }
  } catch {
    return { unavailable: 'render' }
  }
}
