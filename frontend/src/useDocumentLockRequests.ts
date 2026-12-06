import { useEffect, useRef } from 'react'
import { apiFetch, COOKIE_SESSION_TOKEN } from './api'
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

/** The holder answers a lock-release request. A repeated answer leaves the first decision in place. */
export async function answerDocumentLockRequest(requestId: string, decision: 'approve' | 'decline') {
  const result = await apiFetch<{ status: string; filename: string; case_id: string }>(
    `/users/me/document-lock-requests/${requestId}/respond`,
    { method: 'POST', token: COOKIE_SESSION_TOKEN, json: { decision } },
  )
  const message =
    result.status === 'approved'
      ? `You released the lock on ${result.filename}.`
      : result.status === 'expired'
        ? `The request to release ${result.filename} expired. You still have the lock.`
        : `You kept the lock on ${result.filename}.`
  if (result.case_id) refreshMatterFiles(result.case_id)
  return message
}

/** Poll lock-release requests into notifications. The holder answers on the notification card. */
export function useDocumentLockRequests(enabled: boolean) {
  const notes = useNotificationsOptional()
  const notesRef = useRef(notes)
  notesRef.current = notes
  const running = useRef(false)

  useEffect(() => {
    if (!enabled) return
    let stop = false

    async function tick() {
      const notesNow = notesRef.current
      if (running.current || stop) return
      running.current = true
      try {
        const data = await apiFetch<{ incoming: LockNotice[]; outgoing: LockNotice[]; expired?: LockNotice[] }>(
          '/users/me/document-lock-requests',
          { token: COOKIE_SESSION_TOKEN },
        )
        if (stop) return
        for (const item of data.expired ?? []) {
          notesNow?.settleLockRequest(
            item.id,
            `The request to release ${item.filename} expired. You still have the lock.`,
          )
        }
        for (const item of data.incoming) {
          const ask = `${item.requester_name} asked you to release the lock on ${item.filename}.`
          if (!notesNow?.notifications.some((n) => n.lockRequestId === item.id)) {
            notesNow?.push(ask, { lockRequestId: item.id, title: item.filename })
          }
        }
        for (const item of data.outgoing) {
          if (item.status !== 'approved' && item.status !== 'declined' && item.status !== 'expired') continue
          if (item.requester_seen) continue
          const message =
            item.status === 'approved'
              ? `${item.filename} is no longer locked. You can open it for editing.`
              : item.status === 'expired'
                ? `The request to release ${item.filename} expired. ${item.holder_name} still has the lock.`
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
