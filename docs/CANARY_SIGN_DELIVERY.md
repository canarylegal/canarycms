# Durable Canary Sign invitations and reminders

New signing invitations and reminders are queued in the same transaction as their signing/audit changes. A failed enqueue rolls back the business action. Payloads (including signing links and any already-provisioned portal access code) and recipient/access bindings are encrypted at rest. This release does not change login-code generation or queue historical messages.

Existing Send, Amend and Remind actions trigger a best-effort delivery wakeup **after commit**. Submitting a signature also wakes pending invitations so sequential recipients can receive their invitation when eligible. These are on-demand user-action tasks, not scheduled jobs. `CANARY_BACKGROUND_JOBS_ENABLED=0` and disabled timers remain unchanged. A crash can leave work pending for operator dispatch; there is no startup or periodic sweep.

A successful Send or Amend adds an in-app notification under the Canary icon. To view the request and its delivery status, open Matter → Portal → Canary Sign. **Queued** does not mean delivered; provider acceptance does not prove inbox delivery or reading. No delivery record means no tracked evidence, not proof that historical email was sent or unsent.

Each recipient’s current email outcome follows the latest invitation or reminder. Expand the delivery record to see the ID and version for administrator review and, where available, the preceding message outcome. An accepted older message does not establish a newer reminder’s outcome. If an administrator requeues the same delivery, its preceding attempt stays separate from the current queue state.

## Retries and cancellation

The current client retains an `X-Document-Operation-ID` across uncertain Send/Amend/Remind responses and reloads in the same tab. A repeated key with matching inputs returns the original operation; changed inputs are rejected. Other API clients must retain this header for retries. Without a key, a reminder is a new explicit command. Source-file locking also prevents concurrent creation of multiple pending requests for the same document.

Dispatch commits an attempt before contacting a provider. Competing dispatchers cannot send that attempt again. A second eligibility check occurs after the claim and immediately before the provider call. Signing/cancellation and the provider call share the request lock: an already-started send cannot be recalled, but a cancellation committed before delivery prevents it.

Staff reminders create new mail and replace the old signing link; they are not retries of a queued or failed delivery. Staff can remind eligible recipients from the request view. For an outstanding queued, failed, in-progress, or uncertain delivery, check its delivery record and use the administrator workflow below. Later sequential signers cannot be reminded before their turn.

Checks include request state/expiry, firm/matter enablement, outstanding recipient status and routing order, destination/contact identity, signing-token identity, portal access, code identity and session version. No new access code is generated during delivery. Later sequential signers remain pending with `waiting_turn`; inactive or changed targets are cancelled rather than silently redirected. Missing transport configuration is a reviewable failure, not a dropped message.

SMTP's explicit rejection is recorded as failed. A timeout, unexpected Graph response or unknown transport result is **uncertain**. No failed/uncertain/sending message is automatically retried. Stable notification IDs aid provider investigation but are not a guarantee of exactly-once email delivery. A crash after provider acceptance but before recording the result leaves `sending`, never a false recorded success.

## Operator diagnostics and explicit action

Run inside the backend environment:

```sh
python scripts/canary_sign_notifications.py diagnostics
python scripts/canary_sign_notifications.py dispatch --id DELIVERY_UUID --actor-id ADMIN_UUID
```

Diagnostics are read-only and omit addresses, bodies, signing tokens, access codes and provider response text. They expose request/recipient/delivery IDs, current state/version, eligibility, attempt codes and stale claims. Staff-notification batch dispatch excludes external signing mail; the dedicated signing command requires an active administrator. User-action dispatch is restricted to active staff with matter access.

To retry a definite rejection or unconfigured transport after resolving it:

```sh
python scripts/canary_sign_notifications.py retry --id DELIVERY_UUID --actor-id ADMIN_UUID \
  --expected-version CURRENT_VERSION --reason 'Reviewed evidence and resolved failure'
python scripts/canary_sign_notifications.py dispatch --id DELIVERY_UUID --actor-id ADMIN_UUID
```

For `sending` older than 15 minutes, first review with `mark-uncertain`. For uncertain outcomes, inspect provider evidence and use `--acknowledge-uncertain` on retry only after explicitly accepting possible duplicate delivery. Review actions are version-checked and audited. `cancel` supports pending/failed/uncertain deliveries; it cannot recall an accepted or actively sending message. Cancelled stale invitations are not revived by retry: create a new explicit reminder after confirming current eligibility.

No dispatch command was run against dev during verification, and no real recipient mail was sent by deployment testing. No scheduler is installed or enabled. DocuSign dispatch and templates are outside this release.

## Completed signing records

The client receipt provides the signed PDF. The completion certificate stays with the firm: it names the signed file and gives the SHA-256 of those exact bytes. This fingerprint matches copies; it is not an embedded digital signature and does not authenticate the certificate by itself.

For newly completed requests, the searchable certificate lists signers and recorded events. A first-open event records opening the signing request, not proof the document was read. A mail provider's acceptance is not evidence of delivery or identity. Consent wording is included only when the matching version was recorded during submission. Signer email, IP address and browser details remain in the staff-side records and are not published in the shared certificate. Previously generated certificates and signed documents are not rewritten.

## Validation

`test_canary_sign_delivery_postgres.py` uses synthetic contacts and fake senders only. It covers atomic queue rollback, encrypted payloads, HTTP operation replay, concurrent dispatch/reminders, sequential eligibility, cancellation in the claim gap, expiry, token/access/destination changes, provider rejection/timeouts and result-commit failure. Browser retry identities are covered by frontend unit tests. The core workflow restart/restore manifest also authenticates signing delivery bindings and verifies retained attempts.

Diagnostic detail is bounded to 200 deliveries by default (maximum 1,000), with unresolved work listed first and aggregate counts across the entire matching queue. Use `diagnostics --request-id REQUEST_UUID --limit 200` to investigate a particular request; `has_more` indicates additional detail exists. No payloads are printed.
