import type { FeeScaleCategoryOut } from './types'

export type ScaleLinePreview = {
  amountPence: number | null
  vatPence: number | null
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

/** Same figures the quote uses, so VAT and totals are visible while a scale is being built. */
export function previewFeeScaleLines(
  categories: FeeScaleCategoryOut[],
  vatRateBps: number,
): Map<string, ScaleLinePreview> {
  const out = new Map<string, ScaleLinePreview>()
  const rate = Number.isFinite(vatRateBps) ? vatRateBps : 2000
  let sectionMain: number[] = []
  let sectionVat: number[] = []
  let sectionVatable: number[] = []
  const subtotalMain: number[] = []
  const subtotalVat: number[] = []

  function flushSection() {
    sectionMain = []
    sectionVat = []
    sectionVatable = []
  }

  const cats = [...categories].sort((a, b) => a.sort_order - b.sort_order)
  for (const cat of cats) {
    const lines = [...cat.lines].sort((a, b) => a.sort_order - b.sort_order)
    for (const line of lines) {
      if (line.line_kind === 'section_header') {
        flushSection()
        continue
      }
      if (line.line_kind === 'item') {
        const amount = line.default_amount_pence ?? 0
        const vat =
          line.vat_treatment === 'plus_vat' ? Math.round((amount * rate) / 10000) : null
        out.set(line.id, { amountPence: amount, vatPence: vat })
        sectionMain.push(amount)
        if (vat != null) {
          sectionVat.push(vat)
          sectionVatable.push(amount)
        }
        continue
      }
      if (line.line_kind === 'vat') {
        let vat: number | null = null
        if (sectionVat.length) vat = sum(sectionVat)
        else if (sectionVatable.length) {
          vat = Math.round((sum(sectionVatable) * rate) / 10000)
          sectionVat.push(vat)
        }
        out.set(line.id, { amountPence: null, vatPence: vat })
        continue
      }
      if (line.line_kind === 'subtotal') {
        const main = sum(sectionMain)
        const vat = sum(sectionVat)
        out.set(line.id, { amountPence: main, vatPence: vat || null })
        subtotalMain.push(main)
        subtotalVat.push(vat)
        flushSection()
        continue
      }
      if (line.line_kind === 'total') {
        const main = sum(subtotalMain) + sum(sectionMain)
        const vat = sum(subtotalVat) + sum(sectionVat)
        out.set(line.id, { amountPence: main + vat, vatPence: vat || null })
      }
    }
  }
  return out
}
