import type { LedgerEntryOut } from './types'

/** Accounting dates are UK calendar days; audit timestamps retain their exact time. */
export function accountingToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

export function ledgerAccountingDate(entry: LedgerEntryOut): string {
  return entry.transaction_date || (entry.recognised_at || entry.posted_at).slice(0, 10)
}

export function compareLedgerEntries(a: LedgerEntryOut, b: LedgerEntryOut): number {
  return ledgerAccountingDate(a).localeCompare(ledgerAccountingDate(b)) || Date.parse(a.posted_at) - Date.parse(b.posted_at) || a.id.localeCompare(b.id)
}
