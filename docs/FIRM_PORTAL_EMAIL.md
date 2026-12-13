# Firm-package portal email presentation

Core retains email delivery, recipient selection, notification preferences, subjects,
secure URLs, access codes, expiry instructions and audit behaviour. A firm package
can optionally customise the presentation of client-facing portal emails in its
root `canary-firm.json`. No migration or new dependency is required.

```json
"portal_email": {
  "version": 1,
  "accent_colour": "#173F46",
  "highlight_colour": "#F4EFE5",
  "footer_lines": ["Ashbourne & Finch", "Fictional demonstration firm"],
  "introductions": {
    "portal_quote_sent": "Thank you for considering Ashbourne & Finch. Your quote is ready to review.",
    "portal_form_sent": "Please complete your form using our secure client portal."
  }
}
```

Both colours must be six-digit hexadecimal values. The accent is used for buttons,
links and the top rule, and must achieve 4.5:1 contrast with white. The highlight
background must achieve 4.5:1 with Core's dark code text. Core retains the remaining
layout and neutral colours. The existing uploaded portal logo and firm name are
used; the package cannot supply arbitrary remote images or override email URLs.

Footer lines (up to five) and introductions (one per supported event) are plain
text, at most 500 characters each, with no control characters. HTML is escaped;
there is no interpolation or executable template language. Introductions are
added before the Core message and footer lines after it, in HTML and plain text.
They cannot replace or suppress the Core message. Use factual contact/regulatory
details appropriate to the firm; the demonstration footer is not a regulatory claim.

Supported introduction keys:

- `portal_contact_access`
- `portal_contact_folder`
- `portal_matter_exchange_shared`
- `portal_contact_files_added`
- `portal_form_sent`
- `portal_quote_sent`
- `docusign_sign_requested`
- `canary_sign_requested`
- `canary_sign_reminded`

Access-code reset and verification-code emails use the colours and footer but do
not accept custom introductory wording. Staff notifications and password reset
emails are unchanged. Unknown fields, event names, versions, unsafe colours or
oversized text invalidate the entire presentation configuration.

Core reads the manifest afresh for each client email from `FIRM_PACKAGE_DIR`, or
from the parent of `FIRM_MODULE_DIR`, or `/firm`. The manifest read is capped at
256 KB. Missing, removed, invalid, unreadable or incompatible package settings use
Core's existing defaults; email delivery is not disabled and another firm's
settings are never reused. Invalid settings produce a generic server log warning
without logging configuration content or message secrets.

After upgrading Core, editing the mounted manifest needs no restart. Validate the
contract before publishing a package and render sample emails before sending to
clients. Delivery still uses the installation's existing automated-email settings
(Graph or SMTP); this contract changes neither sender nor recipient.
