import { expect, it } from 'vitest'
import { documentStatusTags } from './documentStatus'
import type { FileSummary } from '../types'

const file = (extra: Partial<FileSummary> = {}): FileSummary => ({
  id: 'file-1',
  original_filename: 'Letter.docx',
  mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size_bytes: 10,
  created_at: '2026-12-05T12:00:00Z',
  ...extra,
})

it('leaves a saved document untagged when it is opened without a server session', () => {
  expect(documentStatusTags(file())).toEqual([])
  expect(documentStatusTags(file({ oo_compose_pending: false, edit_presence: null }))).toEqual([])
})

it('shows Draft until the first save, including after a failed save', () => {
  const draft = documentStatusTags(file({ oo_compose_pending: true }))
  expect(draft.map((tag) => tag.label)).toEqual(['Draft'])
  expect(draft[0]?.explanation).toContain('Awaiting first save.')
  expect(draft[0]?.explanation).toContain('may not recover unsaved edits')

  const failed = documentStatusTags(file({ oo_compose_pending: true, oo_save_state: 'failed' }))
  expect(failed[0]?.explanation).toContain('Save Changes to retry')
  expect(failed.some((tag) => tag.id === 'editing')).toBe(false)
})

it('shows Draft and Editing together, and names another editor', () => {
  const mine = documentStatusTags(file({
    oo_compose_pending: true,
    edit_presence: { state: 'editing', display_name: 'UX Desk', is_current_user: true },
  }))
  expect(mine.map((tag) => tag.label)).toEqual(['Draft', 'Editing'])
  expect(mine.find((tag) => tag.id === 'editing')?.resume).toBe(true)

  const theirs = documentStatusTags(file({
    edit_presence: { state: 'editing', display_name: 'Ada Lovelace', is_current_user: false },
  }))
  expect(theirs.map((tag) => tag.id)).toEqual(['editing'])
  expect(theirs[0]?.label).toBe('Editing · Ada Lovelace')
  expect(theirs[0]?.resume).toBe(false)
  expect(theirs[0]?.explanation).toContain('Ada Lovelace')
})

it('shows Locked only when the server says the lock still blocks', () => {
  const locked = documentStatusTags(file({
    edit_presence: {
      state: 'locked',
      reason: 'An edit lock is still held, but the editing session can no longer be confirmed. Editing stays blocked until that lock is released.',
    },
  }))
  expect(locked.map((tag) => tag.label)).toEqual(['Locked'])
  expect(locked[0]?.explanation).toContain('stays blocked')
  expect(locked[0]?.resume).toBe(false)
  expect(documentStatusTags(file({ edit_presence: null })).some((tag) => tag.id === 'locked')).toBe(false)
})
