import { useEffect, useRef } from 'react'
import { apiFetch, COOKIE_SESSION_TOKEN } from './api'
import { useDialogsOptional } from './DialogProvider'
import { useNotificationsOptional } from './NotificationsProvider'
import { signalCaseFilesChanged } from './caseFilesCrossTab'

type LockNotice = {
  id: string
  case_id: string
  file_id: string
  filename: string
  holder_name: string
  requester_name: string
  status: string
  requester_seen: boolean
}

function refreshMatterFiles(caseId: string) {
  signalCaseFilesChanged(caseId)
  window.postMessage({ type: 'canary-files-changed', caseId }, window.location.origin)
}

/** Poll lock-release requests: the holder answers, and the requester is told the result. */
export function useDocumentLockRequests(enabled: boolean) {
  const dialogs = useDialogsOptional()
  const notes = useNotificationsOptional()
  const dialogsRef = useRef(dialogs)
  const notesRef = useRef(notes)
  dialogsRef.current = dialogs
  notesRef.current = notes
  const prompting = useRef(new Set<string>())
  const running = useRef(false)

  useEffect(() => {
    if (!enabled) return
    let stop = false

    async function tick() {
      const dialogsNow = dialogsRef.current
      const notesNow = notesRef.current
      if (!dialogsNow || running.current || stop) return
      running.current = true
      try {
        const data = await apiFetch<{ incoming: LockNotice[]; outgoing: LockNotice[] }>(
          '/users/me/document-lock-requests',
          { token: COOKIE_SESSION_TOKEN },
        )
        if (stop) return
        for (const item of data.incoming) {
          if (prompting.current.has(item.id)) continue
          prompting.current.add(item.id)
          notesNow?.push(`${item.requester_name} asked you to release the lock on ${item.filename}.`)
          const release = await dialogsNow.askConfirm({
            title: 'Release this lock?',
            message: `${item.requester_name} has asked you to release the editing lock on ${item.filename}.`,
            confirmLabel: 'Release lock',
            cancelLabel: 'Keep lock',
          })
          await apiFetch(`/users/me/document-lock-requests/${item.id}/respond`, {
            method: 'POST',
            token: COOKIE_SESSION_TOKEN,
            json: { decision: release ? 'approve' : 'decline' },
          })
          refreshMatterFiles(item.case_id)
          prompting.current.delete(item.id)
        }
        for (const item of data.outgoing) {
          if (item.status !== 'approved' && item.status !== 'declined') continue
          if (item.requester_seen) continue
          const message =
            item.status === 'approved'
              ? `${item.filename} is no longer locked. You can open it for editing.`
              : `${item.holder_name} kept the lock on ${item.filename}.`
          notesNow?.push(message)
          await apiFetch(`/users/me/document-lock-requests/${item.id}/seen`, {
            method: 'POST',
            token: COOKIE_SESSION_TOKEN,
          })
          if (item.status === 'approved') refreshMatterFiles(item.case_id)
        }
      } catch {
        /* The next poll retries. */
      } finally {
        running.current = false
      }
    }

    void tick()
    const timer = window.setInterval(() => void tick(), 4000)
    return () => {
      stop = true
      window.clearInterval(timer)
    }
  }, [enabled])
}
