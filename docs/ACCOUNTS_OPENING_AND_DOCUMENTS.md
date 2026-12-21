# Opening reconciliation and retained accounting documents

On first use, Accounts opens with **Get started** when the installation has no verified client-bank opening and the user has not yet chosen to continue. There is no Opening setup tab. The guide brings client bank details, balance date, bank balance and statement upload together, with **Add another bank account** for additional accounts. There are no Documents, historical-report or bank-management shortcuts in the initial guide. **Continue**, beside **Add another bank account**, becomes available once an active client bank has been created. Selecting it opens all permitted Accounts tabs, even if verification is outstanding. This navigation choice is remembered for that user in the current browser. Server-side posting and reconciliation verification controls remain unchanged; opening the workspace does not verify a balance. Existing verified openings and approved historical reports are preserved, and legacy reports do not satisfy opening verification.

## Cashier workflow

1. In **Get started**, an administrator enters the client bank's name, sort code and account number. Existing active banks needing verification already have their own panels showing the saved bank details; there is no bank-selection dropdown. Use **Add another bank account** for each additional bank. The bin icon at the top right removes an unsaved panel without deleting any stored record. **Add account**, to the right of **Check opening balances**, creates the account without requiring a date, balance or statement. Before adding an account whose balance is unverified, the confirmation reads: **Opening balance has not been verified, continue?** Cancelling creates nothing. Confirming adds an account marked **Awaiting verification**; it does not create a verified opening.
2. In the same panel, enter **Balance as at** (the date of the last completed reconciliation) and **Bank balance (£)** at the end of that date, then select the supporting PDF, CSV, OFX or QFX statement. No date or balance is assumed. Check that the document belongs to this bank and confirms that date and balance.
3. Select **Check opening balances** to save the bank if necessary, retain the original statement and load the client schedule. Statement retention does not import transactions or post ledger entries. If an upload fails after saving the bank, retrying in the same panel uses that bank. Previously retained evidence can be reviewed in the next step; repeated file content for the same bank reuses the original.
4. Check the individual matter balances. Bring missing migrated balances into the existing matter ledgers using the controlled migration form and explicit opening classification. Resolve incorrect bank allocations and negative or unallocated balances through the existing authorised correction controls. Refresh the schedule after corrections.
5. Explain and select only genuine outstanding receipts/payments already posted in those matter balances. Do not post them a second time. Enter the independently verified opening cashbook balance and verification reason.
6. Review the adjusted statement balance, cashbook balance and aggregate client balances. A nominated reconciliation approver can verify only when they agree and evidence is attached. Verification preserves its client schedule, outstanding items, original statement references, signatory and timestamp.
7. Select **Continue** once at least one account exists. Other account panels and outstanding verification do not block access to the workspace; **Get started** is no longer shown in Bank accounts after entering the workspace. If verification is still outstanding, use **Bank accounts → Opening balances** for that bank. This returns to statement retention, client balances, controlled migration entries and verification without restarting Get started. There is no repeated opening-verification reminder on the Accounts submenus. Later cashbook movements start after the verified closing day. Continue normal matching and formal period reconciliation in **Reconciliations**. Add or manage banks subsequently through **Bank accounts**; office banks do not have their own client opening. The existing installation-wide readiness rule still requires at least one verified client opening before new accounting activity, including office posting and invoice approval.

The guide holds unsaved form values only while it remains open. Bank records and retained statements survive leaving or reloading it; unsaved dates, balances and verification explanations must be entered again. Nothing is verified just by uploading a file or creating an account.

Opening corrections retain the previous record and require the existing period reopening controls. Setup does not waive permissions, allow an unexplained balancing posting, infer ambiguous historical classifications, or automatically approve statements.

## Bank lifecycle

Bank accounts uses the available panel width and lists client and office banks, including inactive accounts, with full account numbers. The default-account checkbox is labelled **Default**. Read-only staff use the existing authorised banking endpoint; management actions remain restricted to administrators. Only an administrator can add accounts, change defaults, deactivate or reactivate. Deactivation prevents new posting use under the existing controls; it does not delete accounts, balances, statements or reports. Bank management changes are audited. Reactivation retains the original opening and history.

## Documents

Documents is a searchable, bank/date/type-filtered index of original statements, verified openings, retained reconciliation versions and approved report archives. It includes inactive banks. Downloads apply the existing banking, reporting and matter access controls and are audited.

Every newly imported statement retains its original bytes. Repeated content for the same bank uses the existing original. Historical imports for which no original was retained are explicitly marked **Original not retained**; Canary does not reconstruct a purported original.

Working reconciliation drafts remain editable in Reconciliations. Each saved change, approval and reopening retains a separate, immutable record version. The migration captures the current pre-existing working records without altering them. It cannot recover versions that were never retained before this change. Approved archives continue to use their original stored bytes and existing integrity checks. Use **View** for a readable preview of opening records, saved reports and approved archives. Previews use the retained content and its original status, never current recalculations. Bank/date titles and **Version history** group saved versions; older versions remain individually viewable and downloadable. Search and date filtering preserve the original version numbers. Preview and download events appear in the administrator's accounting audit preset. Record/opening downloads remain structured JSON evidence; approved archives contain the existing formatted report and supporting data.

No document replacement or deletion API or UI exists. PostgreSQL rejects UPDATE, DELETE and TRUNCATE of retained statement, opening and record evidence; approved archives retain their existing protections. The application also rejects ORM modifications. Record versions and statement bytes are checked before download. This is application/database immutability, not separately administered WORM storage: a privileged infrastructure or database administrator can still disable protections or replace storage. Independent immutable backups/storage would be required to protect against that level of access.

## Independent acceptance exercise

Use a disposable installation, never live client funds. Add two client banks and an office bank. For client bank A, establish explicitly classified opening postings of £500 and £400 on two matters, then record a genuine outstanding external receipt of £100 on the first matter. The matter balances are £600 and £400; the statement balance is £900. Verify that adjusted bank £1,000 = cashbook £1,000 = client total £1,000. Bank B should have an independently evidenced zero opening; the office bank should not appear in client setup.

Before verification, try a £999 cashbook, no attachment, an attachment from bank B, an unallocated balance, and a negative matter balance. Each must block verification. Confirm there are no ledger balancing entries created by setup. Correct through the existing posting controls and then verify with a nominated approver.

Save a subsequent draft, change it, approve, reopen with a reason, and correct. Confirm Documents retains the earlier saved versions and the original approved archive. Download the statement and compare it with the supplied file. Deactivate/reactivate the bank and confirm all history remains. Test a cashier without approval permission, a user without reports, and a restricted matter. Validate real migrated data and the statement schedule independently with the firm's cashier/accountant; automated tests do not establish regulatory compliance.

## Enforced opening setup and invoice originals

The initial guide requires an active client bank before **Continue** opens the Accounts workspace. Bank creation and continuing into Accounts do not satisfy the server-side requirement for at least one verified opening dated no later than today. Having only inactive banks or an approved legacy report does not satisfy the verified-opening requirement. Report-only permissions remain unchanged. Existing ledger and
historical report reads, audited reversals and correction controls remain available.
Normal ledger posting, pending approval, invoice creation/approval, invoice receipt
allocation and new bank matches enforce readiness on the server. A subsequently
added client bank needs its own opening; other verified banks remain usable.

A nominated reconciliation approver who also has report, matter and client-posting
permissions can record missing migration entries in the opening guide. Select the
matter, explicit opening/external classification, direction, accounting date and
amount, and provide an authorisation reason. These are normal atomic ledger entries
with bank-side evidence, ordinary period/overdraft checks, audit timestamps and retry
receipts. This is not an alternative cashbook. The form cannot add office legs,
anticipated items, future items or entries after the chosen opening date, and cannot
be used once that bank has an opening. Review existing entries to avoid importing
the same balance twice. Existing corrections must use the audited correction path.

Approved invoices now retain their exact DOCX bytes in an immutable accounting
archive in the approval transaction. The matter copy remains available; changing
it cannot change the retained approval original. Documents lists the invoice's
current status (including voids), provenance and matter link. Invoice staff retain access to invoice documents without Run reports permission;
statement and reconciliation documents still require that permission. Work queue contains
pending items with a read-only invoice preview, rather than a second document list.

After upgrading to `fep1_invoice_documents`, stop application writers, back up the
database and files, and run `python scripts/retain_existing_invoice_documents.py`
with the application's database configuration and files volume. This idempotent
backfill only appends archive records. Historical saved copies are explicitly
labelled **Legacy saved copy; approval original not verified** because their
approval-time contents cannot be proven retrospectively. Missing files, absent
checksums and checksum mismatches are shown as unavailable; they are never
regenerated and presented as originals. Retained rows reject updates, deletion and
truncation in PostgreSQL. Database administrators with authority to change schema
or triggers remain outside application-level immutability guarantees.

Office ledger dates, status and text are applied together by **Search** (or Enter).
Editing a filter leaves the existing results visible until the next successful
search; the applied filter summary identifies those results.

## Interface formatting

The unverified-account confirmation uses Canary's styled confirmation dialog with Add account and Cancel actions; Escape cancels. Sort codes entered in Get started or Bank accounts are automatically grouped as XX-XX-XX, preserving leading zeroes. Documents displays calendar dates as DD/MM/YYYY and uses the same UK format for its date filters, while API filter values remain ISO dates.

## Cashbook exceptions and dismissal

Opening **Accounts → Exceptions** directly loads current cashbook integrity findings for all client banks. **Review in Exceptions** in a cashbook opens that bank's selected period; **All client banks** returns to the current checks. Dismissed warnings remain under **Dismissed cashbook warnings**.

An authorised accounts user can select **Dismiss warning**, enter a reason, and **Confirm dismissal**. This acknowledges the current findings for the firm and suppresses the corresponding cashbook banner. It does not verify an opening, change any balance, resolve a discrepancy or bypass posting/reconciliation controls. Changed findings or a changed underlying client schedule/bank evidence require a fresh acknowledgement; historical cutoffs are separate. A date rollover alone does not revoke a current acknowledgement.

The existing audit record is the dismissal record, committed atomically. Admin Settings → Audit shows the actor, time, bank, findings and reason under `accounts.cashbook_warning.dismiss`; it is also included in the accounting preset. A failed audit transaction cannot persist a dismissal, and repeated submissions for the same findings do not create duplicate audit events. No separate cashbook or schema change is introduced.

## Navigation and current checks

Client cashbook remembers its bank, dates, search and money-direction filter while moving between Accounts tabs. Filtered entries never change the underlying bank balance. On smaller screens the top tabs form one horizontally scrollable row; arrow keys, Home and End remain available.

The Exceptions count includes one warning for each bank with undismissed cashbook findings, plus the existing negative-balance and closed-matter exceptions. Loading and unavailable checks are identified rather than presented as zero. **Refresh exceptions** refreshes both sets of checks. Use **Review opening balances** for bank-specific verification or **Review reconciliation** for matching and formal reporting. A historical cashbook selection remains explicitly labelled with its cutoff; the main tab count represents current checks.

Manual review should include returning to an unverified bank after Continue, verifying it with real supporting evidence, checking a second bank independently, navigating away from a filtered cashbook and back, dismissing a warning with an audit reason, reopening an earlier saved document version, and keyboard navigation at a narrow viewport. A cashier without approval authority must remain unable to verify, and restricted matters must remain unavailable in previews.
