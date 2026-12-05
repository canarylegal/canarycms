import type { FileSummary } from '../types'

export type DocumentStatusTag = {
  id: 'draft' | 'editing' | 'locked'
  label: string
  explanation: string
  tone: 'outstanding' | 'expired'
  resume: boolean
}

/** Tags for the documents list. Saved files stay untagged unless the server reports a session or lock. */
export function documentStatusTags(file: FileSummary): DocumentStatusTag[] {
  const tags: DocumentStatusTag[] = []
  if (file.oo_compose_pending === true) {
    const failed = file.oo_save_state === 'failed'
    tags.push({
      id: 'draft',
      label: 'Draft',
      explanation: failed
        ? 'Awaiting first save. The last save was not confirmed. Open the document and use Save Changes to retry.'
        : 'Awaiting first save. Reopening this draft may not recover unsaved edits.',
      tone: 'outstanding',
      resume: false,
    })
  }
  const presence = file.edit_presence
  if (presence?.state === 'editing') {
    const mine = presence.is_current_user === true
    const name = presence.display_name?.trim()
    tags.push({
      id: 'editing',
      label: mine ? 'Editing' : name ? `Editing · ${name}` : 'Editing',
      explanation: mine
        ? 'You have this document open for editing. Resume editing returns to the same document and does not create a copy.'
        : name
          ? `${name} has this document open. Editing stays blocked until they close it. You can download the last saved copy.`
          : 'Someone else has this document open. Editing stays blocked until they close it. You can download the last saved copy.',
      tone: 'outstanding',
      resume: mine,
    })
  } else if (presence?.state === 'locked') {
    tags.push({
      id: 'locked',
      label: 'Locked',
      explanation: presence.reason?.trim() || 'An edit lock is held and an active editing session cannot be confirmed.',
      tone: 'expired',
      resume: false,
    })
  }
  return tags
}
