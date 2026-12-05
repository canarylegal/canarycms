import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { layoutSignatureInk, renderTypedSignature, scriptFontCoverage, signatureInkBounds } from './canarySignMarks'

afterEach(() => {
  vi.restoreAllMocks()
})

it('recognizes the bundled fonts and refuses script substitution for unsupported glyphs', () => {
  const load = (file: string) => scriptFontCoverage(Uint8Array.from(readFileSync(`public/canary-fonts/${file}`)).buffer)
  const satisfy = load('Satisfy-Regular.ttf')
  const greatVibes = load('GreatVibes-Regular.ttf')
  expect(satisfy('É'.codePointAt(0)!)).toBe(true)
  expect(greatVibes('Ж'.codePointAt(0)!)).toBe(true)
  expect(satisfy('Ж'.codePointAt(0)!)).toBe(false)
  expect(satisfy('李'.codePointAt(0)!)).toBe(false)
  expect(greatVibes('李'.codePointAt(0)!)).toBe(false)
  expect(greatVibes(0x10ffff)).toBe(false)
})

it('crops to the visible alpha even for a sub-pixel antialiased edge', () => {
  const pixels = new Uint8ClampedArray(14 * 8 * 4)
  pixels[(1 * 14 + 12) * 4] = 50 // colored, but transparent
  expect(signatureInkBounds(pixels, 14, 8)).toBeNull()
  pixels[(3 * 14 + 2) * 4 + 3] = 1
  pixels[(6 * 14 + 10) * 4 + 3] = 255
  expect(signatureInkBounds(pixels, 14, 8)).toEqual({ left: 2, top: 3, width: 9, height: 4 })
})

it('anchors width-limited ink just above the line and relaxes insets on very small fields', () => {
  const wide = layoutSignatureInk(140, 50, { width: 650, height: 50 })!
  expect(wide.left).toBeCloseTo(5 / 140)
  expect(wide.width).toBeCloseTo(130 / 140)
  expect(wide.height).toBeCloseTo(10 / 50)
  expect(wide.top).toBeCloseTo(30 / 50)
  const tiny = layoutSignatureInk(1.5, 1, { width: 5, height: 10 })!
  expect(tiny.left).toBeCloseTo(0.25)
  expect(tiny.top).toBeCloseTo(0.2)
  expect(tiny.width).toBeCloseTo(1 / 6)
  expect(tiny.height).toBeCloseTo(0.5)
})

it('renders a long Unicode name once as a complete line, fitting by its ink metrics', async () => {
  let font = ''
  const fillText = vi.fn()
  const drawImage = vi.fn()
  const getImageData = vi.fn((_x: number, _y: number, width: number, height: number) => {
    const data = new Uint8ClampedArray(width * height * 4)
    data[(4 * width + 4) * 4 + 3] = 255
    data[(70 * width + 1590) * 4 + 3] = 255
    return { data }
  })
  const ctx = {
    set font(value: string) { font = value },
    get font() { return font },
    measureText: vi.fn((name: string) => ({
      actualBoundingBoxLeft: 3,
      actualBoundingBoxRight: name.length * parseFloat(font) * 0.68,
      actualBoundingBoxAscent: parseFloat(font),
      actualBoundingBoxDescent: 16,
    })),
    fillText, getImageData, drawImage,
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,actual-mark')
  const text = '李 Jose\u0301-Sebastián Éléonore de la Cruz-Smith'
  const raster = await renderTypedSignature(text, 'plain')
  expect(fillText).toHaveBeenCalledExactlyOnceWith(text.normalize('NFC'), 7, expect.any(Number))
  expect(parseFloat(font)).toBeLessThan(144)
  expect(raster).toEqual({ mark: { width: 1587, height: 67, image_b64: 'actual-mark', mode: 'type', text } })
})
