# Firm-provided Support

The sidebar **Support** entry is a Core-rendered extension configured by the
installation's firm package. This is separate from OnlyOffice and commercial
licensing. A package does not need a JavaScript module to supply Support.

Core owns authentication, the menu, the ticket form, SMTP delivery and its audit
trail. The package owns provider identity, contacts, labels and destinations.
Core does not supply a default Canary helpdesk or recipient. With no `support`
configuration, the sidebar entry is hidden and ticket submission is unavailable.

## Contract version 1

Add this optional field to the package's root `canary-firm.json` (manifest
version 1). These are illustrative addresses; replace them before deployment.

```json
{
  "version": 1,
  "package_id": "example-firm",
  "package_version": "1.1.0",
  "requires_canary": ">=2.0.0 <3.0.0",
  "support": {
    "version": 1,
    "provider": "Your support provider",
    "contact": {
      "email": "support@example.com",
      "phone": "+44 20 7946 0000",
      "url": "https://help.example.com"
    },
    "actions": [
      {
        "id": "ticket",
        "label": "Submit support ticket",
        "type": "email",
        "category": "support",
        "recipient": "support@example.com"
      },
      {
        "id": "bug",
        "label": "Report a bug",
        "type": "email",
        "category": "bug",
        "recipient": "bugs@example.com"
      },
      {
        "id": "helpdesk",
        "label": "Open helpdesk",
        "type": "link",
        "url": "https://help.example.com/tickets"
      }
    ]
  }
}
```

Retain your package's existing `mounts`, `modules` and other metadata. At least
one contact method is required; the actions list is optional. Email actions use
the installation's existing firm email service and require working SMTP settings.
Link actions open the provider's HTTPS site in a new tab; Core does not create
tickets in that external service or transmit credentials to it. No arbitrary
HTML, JavaScript, shell commands or backend hooks are accepted in this contract.

There may be at most eight actions with unique IDs. IDs use lower-case letters,
digits, underscores and hyphens, start with a letter, and are at most 40
characters. Provider names are at most 120 characters and labels at most 80.
Links must use HTTPS without embedded credentials. Unknown Support fields and
contract versions are rejected. See `backend/app/firm_support.py` for the schema.
Both action destinations and contact details are visible to authenticated staff;
do not place credentials or secret tokens in them.

## Refresh, withdrawal and fallback

`GET /support/config` requires staff authentication and is not cacheable. Core
reads `FIRM_PACKAGE_DIR/canary-firm.json` (or the parent of `FIRM_MODULE_DIR`)
on each request. The UI checks on load, window focus and opening Support.

The form displays the selected provider and email recipient. Submission includes
only the action ID and a revision of the reviewed configuration, plus ticket
fields. Core reads and validates the package again before sending. Changed
routing, an unavailable package or withdrawn action prevents sending; the user
must reopen Support and review its current options. A client cannot nominate a
recipient. Successful sends retain the existing audit event and additionally
record package, provider, action ID and configuration revision.

Core retains **contact information only** in `firm_settings.support_contact_cache_json`.
If the package disappears, is invalid or is incompatible, the last validated
contacts remain visible for that same package directory. Cached actions are
never executable. A different package path cannot inherit the old provider's
contacts. Package detachment clears the cache. Removing `support` (or setting it
to `null`) explicitly hides Support and clears the fallback. If the package has
never supplied valid contact details, there is no fallback to display.

The browser also falls back to contacts only if its config request fails. This
is a display fallback, not an offline email queue. Failed submissions retain the
draft and show an error; they are not presented as sent.

## Upgrading an existing installation

Back up the database and configuration using the normal upgrade procedure before
running the additive `fej0_firm_support_contact` migration. No accounts, existing
support audit history, email settings or legacy branding values are removed.
The old `brand_support_inbox` value and support-inbox environment variables do
**not** activate this menu or route new tickets. Transfer the intended destination
into the package contract explicitly. The old Support inbox control is removed
from Firm Details to avoid two competing configurations.

Deploy a matching Core and frontend build together: old clients posting `kind`
without `action_id` and `revision` are deliberately rejected. Publish a package
revision with the Support contract before upgrading if uninterrupted access to
the menu is required. Maintain the provider contact details outside the app too.

No installed firm packages or running deployments are automatically modified by
this Core change. Ticket email delivery retains the existing synchronous SMTP
semantics; it is not a helpdesk database or a durable delivery queue.

## Verification

`backend/tests/test_firm_support.py` covers schema, routing, revision checks,
withdrawal and contact fallback with captured email delivery. PostgreSQL HTTP
tests in `test_reset_and_support_security.py` verify authentication and generic
failure responses. `frontend/src/FirmSupportMenu.test.tsx` covers menu and draft
behaviour. The disposable `scripts/test-core-workflows.sh` suite includes browser
workflows against a mounted synthetic firm package as well as service fixtures
for failure states; it never sends external support emails.
