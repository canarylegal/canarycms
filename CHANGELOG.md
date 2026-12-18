# Changelog

All notable releases of Canary CMS are documented here. Prefer a tagged release over floating `main` when deploying (see `docs/DEPLOYMENT.md`).

## [Unreleased]

No changes recorded yet.

## [3.0.1] — Canary v3 “Dawn” — 2026-12-18

Maintenance updates with refinements to everyday accounting workflows.

### Improvements
- Clearer month-end reporting, with consistent reporting dates and separate presentation of internal matter transfers and bank movements.
- A smoother approval workflow for anticipated client payments, with bank account and payment method details available before approval.
- Additional statement-import checks for repeated files and OFX account/currency details, with clearer guidance where file metadata is unavailable.
- Greater visibility of historical client balances awaiting bank allocation.

See the [v3.0.1 upgrade guide](https://github.com/canarylegal/canarycms/blob/v3.0.1/docs/releases/v3.0.1.md) for deployment details.

## [3.0.0] — Canary v3 “Dawn” — 2026-12-17

### Release notes
- See [the Dawn release guide](docs/releases/v3.0.0.md) for installation, upgrades, rollback and licensing. Availability is determined by the official GitHub Release.
- This release tree carries the existing Commercial Source Licence Version 2.0, unchanged. Application and licence version numbers are independent; Production Use requires a current commercial agreement.

### Changed
- Canary can connect to an existing OnlyOffice Document Server, with a configurable frontend proxy and optional deployment-specific document keys. Bundled OnlyOffice remains the default; see [shared-server configuration](docs/SHARED_ONLYOFFICE.md).
- Development branches and stable release trees have separate licensing terms. Read the licence in the exact revision being deployed.
- Matter and quote creation review includes portal and property choices, direct edit links, and one-click client linking with directory match suggestions. Empty lists distinguish no data from no matching results.
- Canary Sign is available from the document menu, with keyboard field placement and per-signer email delivery status. New requests are confirmed under the Canary notifications icon. On the client side, signers can jump to fields on the PDF, zoom in, and save shared form answers before signing and handing them off.
- Signers can cycle through unnamed typed styles, place the chosen mark on the document, undo drawing strokes, and reuse a signature on another field in the same request.
- Canary Sign completion certificates are now searchable, include the recorded signing events, and identify the exact signed PDF with a SHA-256 fingerprint. The shared certificate no longer distributes signers' email addresses, IP addresses, or browser details.
- A client with one signature sees the document, that signature, and submit; the checklist and field list appear when there are several fields. Decline to sign is a button and asks for a reason. The client portal lists one button per matter and opens that matter's tasks from it. Outstanding tasks say "Click here to complete"; the date appears once a task is completed. Clients can turn sharing emails on or off from Notification settings. Signing, form, and quote emails stay on. After signing, Back returns a portal client to the matter with the task completed, and a signing-only session says the signature is recorded. The client can download the signed document; the receipt does not repeat the document preview or offer the completion certificate. Forms saved and closed are kept for the next sign-in, and show the downloadable receipt on submission. A completed Canary Sign request offers the signed document and completion certificate on the matter, quote review includes PDF zoom and a separate acceptance confirmation, and shared folders support keyboard navigation and upload.

### Fixed
- Creating, promoting or reactivating the first active administrator initializes all six bundled global templates immediately. Existing edits are preserved; concurrent imports are serialized and failed imports roll back the account and copied files.
- Letters, documents, quotes and emails default to All clients while preserving None and individual-client choices. Blank letters resolve merge fields even without a selected contact.
- Long quotes keep fee rows together, repeat table headings and retain the closing with the fee earner's name. Quotes without a fee scale no longer show an empty fee-table header, and salutations are no longer duplicated.
- Completion statements use the correct balance labels; letterhead style/media merging and Unicode email previews preserve their content.
- Recovery browser verification selects All matters. Calendar, email and document-search defects found during release QA are corrected.
- Email preview sanitization uses the updated DOMPurify dependency with regression coverage.
- Retrying matter creation after an interrupted save no longer duplicates the matter or its client links.
- A blank drawing no longer counts as a Canary Sign signature. Refreshing a signing session restores the request or its receipt.
- Canary Sign marks no longer cover the underlying document with a white box, and completion certificates paginate instead of dropping signers.
- Refresh restores the current matter, form, quote or shared folder. Unsubmitted form answers are saved in the current tab, and an invalid form or quote invitation no longer clears an existing portal session.

## [2.0.0] — 2026-10-04

Current `.dev` line cut as the first **2.x** release. Prefer this tag over floating `main` when deploying.

### Licence
- Historical correction: the `v2.0.0` tag currently contains the Development Source Licence. The original release-preparation commit introduced the commercial text described below, but that description does not match the tagged file. Existing tags are not changed; the licence in each exact revision remains authoritative.
- Replaces the previous Internal Use Source-Available Licence with the **Canary CMS Commercial Source Licence Version 2.0** for this release and later tags that ship under it. Evaluation / inspection remains available; Production Use requires a commercial agreement. See `LICENSE.txt`. Older tags keep the licence file distributed with that tag.

### Highlights
- Demo polish: portal branding (centred login on custom canvas), letterheads / precedents, Canary Sign and Thunderbird open-from-Canary reliability.
- Thunderbird add-on **1.5.33**: OS-level `canary-eml:` wake for closed Thunderbird (Firefox does not hand off `ext+…`), clearer sign-in prompts, handoff auth status.
- Staff support / bug ticket modal e-mailing Canary support.
- Matter list remains firm-wide by design; lock / allow-list rules apply on open (documented in code). Search still filters restricted matters.
- Portal login card vertically centred on the sign-in screen.

### Operator notes
- Pin deployments to ``v2.0.0`` (or newer) rather than floating ``main``.
- Confirm commercial licensing before Production Use under the v2.0 licence.

## [1.1.0] — 2026-09-16

Security hardening from pen-test rounds CL-05–20, structural maintainability splits, portal branding, and expanded automated tests.

### Added
- Client portal page background is configurable per firm (Admin → Firm details: colour picker + hex); staff UI colours are unchanged.

### Changed
- Structural split of hotspot modules: fat `files`/`portal` routers thinned behind services; `docx_util` packaged by concern; Admin/CaseDetail/Reports/Calendar UI broken into focused modules.
- Frontend Vitest baseline expanded (portal/case helpers, API error detail, navigation) — still unit-level, not E2E.
- Backend unit coverage expanded for Canary Sign, document edit sessions, Radicale calendar helpers, portal auth/OTP/grants/forms, and Files / OnlyOffice SSRF + mutate / folder / force-save paths.

### Security
- Document session GET/HEAD responses send ``Cache-Control: private, no-store`` (and the frontend proxy mirrors that) so CDN/shared caches cannot keep serving a pre-issued session URL after account disable or matter deny (CL-07).
- Concurrent file rename requires ``expected_original_filename`` (compare-and-swap on the client-observed name) plus a try-lock, so barrier races from the same starting name return 200/409 rather than 200/200 (CL-19).
- Concurrent invoice approve and void share a non-blocking advisory try-lock so only one mutation succeeds; the other receives HTTP 409 (CL-20).
- ONLYOffice browser Save Changes / force-save / downloadAs persist are rejected after ``release-edit`` (and the Document Server callback no longer writes bytes without an active authorised edit session), closing post-release writes (CL-18).
- WebAuthn login begin returns the same HTTP 401 `Invalid credentials` when the account is unknown or has no passkeys (CL-16).
- Case/contact search rejects queries containing NUL bytes with HTTP 400 instead of HTTP 500 (CL-17).
- Invoice approve and void lock the invoice row before ledger mutations (same order) and map deadlocks/stale races to HTTP 409 instead of 500 (CL-13).
- File move takes the matter folder-ops lock and row locks; missing source object or concurrent parent deletion returns HTTP 409 instead of 500 (CL-12).
- After upload into a folder, recursive delete conflicts for a short settle window (and when files are newer than the delete request start) so a concurrent delete cannot remove an object the uploader was just told exists (CL-09).
- Pending ledger approve/edit/reject take a per-pair advisory try-lock and row locks; concurrent loss (including rejection winning an approve race) returns HTTP 409 instead of 500 (CL-14). Simultaneous edit versus approve cannot both succeed — the loser receives HTTP 409 (CL-15).
- Connection pool check-in runs ``pg_advisory_unlock_all()`` then ``rollback`` so session-level folder locks cannot stick on recycled connections (CL-11) without leaving the connection ``INTRANS`` (which caused HTTP 500 on login).
- Recursive folder delete stamps request start and returns HTTP 409 (without deleting) if a non-system file was created after that instant, so a concurrent upload that already returned 201 keeps a durable object (CL-09).
- Upload into a folder holds a session-level folder-ops lock for the whole request (including the byte stream) so concurrent recursive delete returns HTTP 409 while the upload is in flight; destination existence is still checked before commit (CL-09).
- Invoice approval flushes the generated document ``file`` row before linking ``document_file_id``, and wraps document save in a savepoint so a document failure cannot abort financial approval (CL-08). Approval remains idempotent and blocks direct ledger approve/edit/reject of pending invoice-origin pairs.
- Concurrent same-file rename takes a row lock and returns HTTP 409 if the on-disk object was already moved (CL-10).
- Rename/move/delete of checked-out files (and their folders) returns HTTP 409 instead of breaking editor URLs (CL-06).
- Concurrent folder rename is serialized per matter and returns 409 on conflict instead of intermittent 500 (CL-05).
- Edit sessions re-check account active + matter access; disable/deny releases open sessions (CL-07). Browser DocsAPI uses the same document URL; Canary GET/PUT are revoked after deny/disable (open editor tabs may still show a previously fetched copy until closed).
- Staff logout bumps ``auth_token_version`` so bearer JWTs stop working immediately (not only the HttpOnly cookie).
- Staff and firm-default signature uploads decode and re-encode image bytes; HTML labelled as PNG is rejected.
- Portal browse/upload reject `..` and absolute folder inputs with HTTP 400 (was unhandled 500).

### Fixed
- Admin → Storage no longer returns HTTP 500 when the backend has no Docker CLI/`docker.sock` (default notify-only deploy); it reports bind-mount and database sizes with a note that Docker image totals are omitted.
- Documents multi-select Download downloads every selected file (not only the right-clicked one).
- Editing a contact's type or name while an active portal access code exists prompts to revoke that code, so replacing a person on the same contact record cannot silently leave the previous portal login usable.
- Contacts can merge a duplicate global contact into the survivor: matter links and portal grants are moved, both portal codes are revoked, and a fresh client portal code is issued when either side had access (optional e-mail of the new code). Merge is available on the global contact card and on the matter contact edit screen. Before confirming, staff review both contacts side by side (mismatches highlighted) plus the merge impact.
- Cancelling the portal identity warning aborts the save and does not revoke access; a failed portal status load no longer looks like “no access / grant again”.
- Portal client e-mails state why access was granted, name the firm, and explain how to recover if a code fails.
- Portal staff alerts for uploads, completed forms, and quote responses include the matter reference in the subject, a next-step line, and a deep link to open the matter in Canary.
- Matter portal staff notification recipients use a multi-select of Canary users (empty selection keeps fee-earner default).

### Ops / release readiness
- Admin → Deploy defaults to **`latest-release`** (compare to newest GitHub Release tip, not floating `main`).
- Backend rejects `.env.example` `CHANGE_ME_*` / all-`#` secret placeholders at startup.
- Go-live checklist and README quick start require generated secrets and tag-pinned checkouts.
- Portal smoke workflow runs on `v*` tags and on compose/backend image path changes; healthier wait/logging.
- Fix duplicate Alembic revision id that blocked cold `alembic upgrade head` (portal smoke / fresh installs).

### Operator notes
- Prefer pin to ``v1.1.0`` (or newer) over floating ``main``.
- File rename API now requires ``expected_original_filename`` (staff UI updated).

## [1.0.0] — 2026-09-11

First named production baseline. Active development continues; `1.x` will move with minor/patch releases.

### Highlights
- **CI green** on `main` (backend pytest, frontend Vitest/build, Thunderbird lint/package).
- **Notify-only Admin → Deploy** — no in-app “Update now”; backend does not mount `docker.sock`. Host/SSH or CI applies updates.
- **Production hardening** from the preceding `main` line (session cookie posture, compose bind defaults, related security work).
- **Frontend maintainability** — App shell and CaseDetail split into focused modules with lazy routes where useful.
- **Matter exchange portal** access included in the hardened baseline.

### Operator notes
- Pin deploys to this tag (`v1.0.0`), not an unreviewed `main` tip.
- Former GUI Compose updater code is retained fail-closed on purpose; see module docs under `backend/app/local_compose_update.py` and `docs/DEPLOYMENT.md`.
- Thunderbird add-in versioning remains separate (`thunderbird-addin` / `thunderbird-v*` workflow).

[1.1.0]: https://github.com/canarylegal/canarycms/releases/tag/v1.1.0
[1.0.0]: https://github.com/canarylegal/canarycms/releases/tag/v1.0.0
