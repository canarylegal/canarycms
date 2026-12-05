export const STAFF_FIELD_TYPES = [
  ['signature', 'Signature'],
  ['printed_name', 'Printed name'],
  ['date', 'Date'],
  ['initials', 'Initials'],
  ['checkbox', 'Checkbox'],
] as const

export type StaffFieldType = typeof STAFF_FIELD_TYPES[number][0]
export type FieldPosition = { page: number; x_pct: number; y_pct: number; w_pct: number; h_pct: number }
export type StaffPlacedField = FieldPosition & {
  key: string
  field_type: StaffFieldType
  recipientKey: string
  label: string
  required: boolean
}

export function clampFieldPosition(position: FieldPosition): FieldPosition {
  const { w_pct, h_pct } = position
  return {
    ...position,
    x_pct: Math.max(0, Math.min(100 - w_pct, position.x_pct)),
    y_pct: Math.max(0, Math.min(100 - h_pct, position.y_pct)),
  }
}
