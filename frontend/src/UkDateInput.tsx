import { useEffect, useState } from 'react'

/** ISO `YYYY-MM-DD` to `dd/mm/yyyy`. Empty when the value is not a calendar date. */
export function isoToUkDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim())
  if (!m) return ''
  return `${m[3]}/${m[2]}/${m[1]}`
}

/** `d/m/yyyy` or `dd/mm/yyyy` to ISO, or null when incomplete or not a real date. */
export function ukDateToIso(text: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim())
  if (!m) return null
  const day = Number(m[1])
  const month = Number(m[2])
  const year = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const dt = new Date(Date.UTC(year, month - 1, day))
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Day/month/year date field. The value stays ISO (`YYYY-MM-DD`) so it does not follow the browser locale.
 */
export function UkDateInput({
  value,
  onChange,
  disabled,
  required,
  id,
  ariaLabel = 'Date (dd/mm/yyyy)',
}: {
  value: string
  onChange: (iso: string) => void
  disabled?: boolean
  required?: boolean
  id?: string
  ariaLabel?: string
}) {
  const [text, setText] = useState(() => isoToUkDate(value))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) setText(isoToUkDate(value))
  }, [value, focused])

  return (
    <input
      id={id}
      inputMode="numeric"
      placeholder="dd/mm/yyyy"
      autoComplete="off"
      spellCheck={false}
      disabled={disabled}
      required={required}
      aria-label={ariaLabel}
      value={text}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        const next = e.target.value
        setText(next)
        if (next.trim() === '') {
          onChange('')
          return
        }
        const iso = ukDateToIso(next)
        if (iso) onChange(iso)
      }}
      onBlur={() => {
        setFocused(false)
        const iso = ukDateToIso(text)
        if (iso) {
          onChange(iso)
          setText(isoToUkDate(iso))
          return
        }
        if (text.trim() === '') {
          onChange('')
          setText('')
          return
        }
        setText(isoToUkDate(value))
      }}
    />
  )
}
