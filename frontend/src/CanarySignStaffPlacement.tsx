import { useState } from 'react'
import { defaultFieldSize } from './CanarySignPdfDocument'
import { clampFieldPosition, type FieldPosition, type StaffFieldType, type StaffPlacedField } from './canarySignStaffFields'

export function KeyboardFieldPosition({
  visiblePage, pageCount, field, fieldType, disabled, onPosition,
}: {
  visiblePage: number
  pageCount: number
  field: StaffPlacedField | undefined
  fieldType: StaffFieldType
  disabled: boolean
  onPosition: (position: FieldPosition) => void
}) {
  const coords = [
    ['page', 'Page', 1, pageCount, 1],
    ['x_pct', 'Left (%)', 0, 100, 0.1],
    ['y_pct', 'Top (%)', 0, 100, 0.1],
    ['w_pct', 'Width (%)', 1, 100, 0.1],
    ['h_pct', 'Height (%)', 1, 100, 0.1],
  ] as const
  const starting = field ?? { page: visiblePage, x_pct: 10, y_pct: 80, ...defaultFieldSize(fieldType) }
  const source = JSON.stringify([field?.key, ...coords.map(([key]) => starting[key])])
  const initialValues = () => Object.fromEntries(coords.map(([key]) => [key, String(Number(starting[key].toFixed(2)))]))
  const [draft, setDraft] = useState(() => ({ source, values: initialValues() }))
  const [invalid, setInvalid] = useState(false)
  let values = draft.values
  if (draft.source !== source) {
    values = initialValues()
    setDraft({ source, values })
    setInvalid(false)
  }

  function apply() {
    if (coords.some(([key, , min, max]) => {
      const value = Number(values[key])
      return values[key].trim() === '' || !Number.isFinite(value) || value < min || value > max ||
        (key === 'page' && !Number.isInteger(value))
    })) {
      setInvalid(true)
      return
    }
    const position = clampFieldPosition({
      page: Number(values.page), x_pct: Number(values.x_pct), y_pct: Number(values.y_pct),
      w_pct: Number(values.w_pct), h_pct: Number(values.h_pct),
    })
    setInvalid(false)
    setDraft({ source, values: Object.fromEntries(coords.map(([key]) => [key, String(position[key])])) })
    onPosition(position)
  }

  return (
    <div className="canarySignStaff__position">
      <p className="muted">Measure from the page’s top-left corner. Use arrow keys in a number box to make small adjustments.</p>
      <div className="canarySignStaff__coordinates">
        {coords.map(([key, label, min, max, step]) => (
          <label className="field" key={key}>
            <span>{label}</span>
            <input
              type="number" value={values[key]} min={min} max={max} step={step} disabled={disabled}
              onChange={(event) => {
                setInvalid(false)
                  setDraft({ source, values: { ...values, [key]: event.target.value } })
              }}
            />
          </label>
        ))}
      </div>
      {invalid ? <p role="alert">Enter a valid page and percentages within the ranges shown in the fields.</p> : null}
      <button type="button" className="btn" disabled={disabled} onClick={apply}>
        {field ? 'Apply field position' : 'Place field at position'}
      </button>
    </div>
  )
}
