# Classic Outlook saved-email opener

This Windows helper opens Canary's stored `.eml` copy directly in classic Outlook. It does not depend on the original message still existing in the mailbox, Microsoft Graph, or a running web add-in. The web app uses the `canary-outlook:` protocol after obtaining its existing short-lived, file-scoped download token.

**Windows/Outlook acceptance testing is required before rolling this out.** Automated Windows CI compiles the helper and checks URL validation, response validation, exact MIME-byte preservation, and Outlook launch arguments. CI does not have Outlook installed and cannot prove that an Outlook window opens.

## Install on a test Windows computer

1. Download `classic-outlook-helper` from the successful GitHub Actions run for the exact Core revision. Extract both the artifact and `CanaryClassicOutlook.zip`.
2. Run `CanaryOutlook.exe`. Enter your Canary HTTPS origin, e.g. `https://demo.canarylegalsoftware.co.uk`. Check the detected classic `OUTLOOK.EXE` path; new Outlook's `olk.exe` is not supported.
3. Choose **Install helper**. This registers the protocol for the current Windows user only. No administrator rights, Microsoft password, mailbox permissions or PowerShell execution-policy changes are required.
4. With the matching Core frontend deployed, select Mail program → Outlook in Canary. Open a stored email and choose **Open in Outlook**. Accept the browser's external-application prompt.

The build is currently unsigned. Follow your organisation's normal software approval/signing process; do not disable Windows protections. A signed installer is needed for general distribution.

## Acceptance test

Use a disposable, non-confidential email with a known sender, timestamp, body, inline image and attachment. Check opening when Outlook is already running and when it is closed, and when the original email has been removed from the mailbox. Verify the email opens for reading, preserves its content and attachments, and does not create a mailbox item or send anything. Repeat with a saved sent email. Reject the browser prompt once and verify the preview remains usable. Test an expired link, a revoked case permission, and a wrong configured origin. Confirm the separate Download .eml button still works.

The web page cannot prove an external program opened successfully; it reports only that it dispatched the request. The helper displays the failed step (download, Internet-zone marking or Outlook launch) and safe Windows/network error codes without including tokens, URLs, paths or email contents. Download errors include the HTTP status when available.

To update the helper, close any error dialog, extract the new build into a separate folder and run it. Choose **Install helper** again; this replaces the installed executable and keeps the Canary site address. The helper targets .NET Framework 4.8 and uses Windows device-path syntax to retain the Internet-zone marker without legacy path parsing rejecting the NTFS stream.

## Boundaries and retention

Only the configured HTTPS origin and the precise `/api/cases/{uuid}/files/{uuid}/eml-open?token={JWT}` endpoint are allowed. Redirects, credentials in URLs, alternate commands, extra parameters and non-email responses are rejected. Downloads are capped at 100 MB. Existing server authentication, case access and expiry rules apply. No persistent API token is stored.

The exact email bytes are stored under `%LOCALAPPDATA%\Canary\ClassicOutlook\Cache`, with random filenames and an Internet-zone marker. They are opened using classic `OUTLOOK.EXE /eml` with a fixed command and no shell. Copies older than 24 hours are removed on the next opening request; files Outlook still holds are retried later. Copies remain on an inactive computer until the helper is used again or uninstalled.

Run the installed `CanaryOutlook.exe --uninstall` to remove its protocol registration, configuration and unlocked cached copies. Then delete the helper folder. It does not change the default `.eml` association or Outlook security settings.

## Build

On Windows with .NET Framework 4.8 or later, run `./deploy/classic-outlook/build.ps1`. This uses the OS framework compiler, without package downloads. The same command runs in `.github/workflows/classic-outlook.yml`.
