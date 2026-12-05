import { apiFetch, type ApiError } from '../api'
import type { ConfirmChoice, ConfirmOptions } from '../DialogProvider'

export type LockPromptDialogs = {
  askConfirm: (opts: ConfirmOptions) => Promise<boolean>
  askConfirmChoice: (opts: ConfirmOptions & { secondaryLabel: string }) => Promise<ConfirmChoice>
}

type LockRequest = { id: string }

/** Ask how to proceed when another named user holds the edit lock. */
export async function promptForLockedDocument(args: {
  dialogs: LockPromptDialogs
  token: string
  caseId: string
  fileId: string
  holderName: string
}): Promise<'view' | 'waiting' | 'cancel'> {
  const name = args.holderName.trim() || 'Another user'
  const choice = await args.dialogs.askConfirmChoice({
    title: 'Document locked',
    message: `${name} has this document locked for editing.`,
    confirmLabel: 'Open in read only',
    secondaryLabel: 'Request lock release',
    cancelLabel: 'Cancel',
  })
  if (choice === 'cancel') return 'cancel'
  if (choice === 'confirm') return 'view'
  let created: LockRequest
  try {
    created = await apiFetch<LockRequest>(`/cases/${args.caseId}/files/${args.fileId}/lock-release-request`, {
      method: 'POST',
      token: args.token,
    })
  } catch (error) {
    const message = (error as ApiError).message || 'The lock release request could not be sent.'
    await args.dialogs.askConfirm({
      title: 'Request not sent',
      message,
      confirmLabel: 'Close',
      cancelLabel: 'Close',
    })
    return 'cancel'
  }
  const minimise = await args.dialogs.askConfirm({
    title: 'Lock release requested',
    message: `A request has been sent to ${name}. You can keep working, and you will be notified when they release the lock or keep it.`,
    confirmLabel: 'Minimise',
    cancelLabel: 'Cancel',
  })
  if (!minimise) {
    try {
      await apiFetch(`/cases/${args.caseId}/files/${args.fileId}/lock-release-requests/${created.id}/withdraw`, {
        method: 'POST',
        token: args.token,
      })
    } catch {
      /* The request may already have been answered. */
    }
    return 'cancel'
  }
  return 'waiting'
}
