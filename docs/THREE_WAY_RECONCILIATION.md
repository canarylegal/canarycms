# Three-way client account reconciliation

This workflow is for professional review, not a claim of regulatory compliance.
It adds no separately maintained cashbook. Product version and release tags are unchanged.

## Accounting records and independence

Existing client and office accounts, posting pairs, approval permissions, bank locks,
period controls, overdraft checks and compensating reversals remain in use. Each new
client posting can record its accounting classification and bank-side account, signed
amount and recognition date on the existing posting record. The posting service writes
both sides in the same transaction; failure of its audit rolls back both. Approved
bank evidence is protected from updates in PostgreSQL. Pending postings can be
explicitly classified before approval; their bank evidence is captured on approval.

Classifications are external receipt/payment, migrated opening balance, linked internal
matter transfer, and compensating book correction. Internal transfers and their linked
reversals have zero bank movement. Client-to-office payments have an external client-bank
payment and the existing office ledger leg. A reversal is a book correction, not evidence
that a refund physically reached the bank. Use a separate actual external transaction
when money moves. Unmatched bank activity remains visible after a reversal.

Historical rows are not backfilled or classified from their descriptions or payment methods.
For new API requests without an explicit classification, ordinary bank payment methods
identify the new external operation; `journal`, `other`, or absent methods remain
unclassified. The staff posting screen records the cashier's explicit classification.
Approved historical ambiguity is resolved through verified cutover evidence and existing
correction procedures, not by silently rewriting the original records.

The cashbook is **verified opening book balance + subsequent captured bank-side receipts
− payments, including signed book corrections**. Internal allocations add zero.
The client total is calculated separately from approved, non-anticipated matter entries
allocated to the selected bank at the recognition cutoff. Negative balances are included
and flagged. Unallocated balances are shown separately and block approval.

This checks captured bank amounts/accounts/dates against their matter allocations and
against an external verified statement. It does not make the two internal records
independently entered books: both originate in one posting workflow. A common posting
error, deletion outside supported controls, or a wrong client allocation preserving the
overall total can evade arithmetic comparison. Review individual schedules, source
instructions and bank evidence. Zero differences alone are not proof of correctness.

## Opening balances and migration

1. Configure the correct client bank accounts. Resolve missing allocations and negative
   balances through the existing authorised correction workflow. Do not guess bank allocations.
2. Record migrated client balances using the explicit opening classification, retaining
   the original source schedule and audit evidence. Existing legacy balances can instead
   be covered by a reviewed cutover; they are not retrospectively relabelled.
3. In **Accounts → Reconciliations**, choose **New reconciliation**, select the bank in **Statement**, open **Review**, and complete **Verify opening
   balances and migration outstanding items**. Choose the closing cutover date and review
   the individual client schedule.
4. Enter the verified cashbook and bank closing balances. Identify outstanding receipts
   and payments by selecting their existing posting records through individual explanations.
   These items must already be represented in client balances: **do not post them again**.
   Where only net client balances were migrated, establish the supporting opening and
   outstanding posting breakdown using the existing posting workflow before verification;
   an unsupported amount cannot be entered merely to balance the reconciliation.
5. Supply a source reference and verification reason. An authorised approver verifies:
   opening statement + outstanding receipts − outstanding payments = opening cashbook
   = opening client schedule. No future opening date, unresolved allocation or negative
   client balance is accepted.
6. Opening evidence is append-only. Corrections require affected approved periods to be
   reopened, a reason, and a new verification linked to the preceding version. Existing
   approval archives remain unchanged. A subsequent report flags a changed opening client
   schedule or statement lines newly imported inside the verified opening period.

For a genuinely new account, verify a zero opening with an empty schedule and bank evidence
before its first movements. Reports before the current verified cutover cannot be approved
through this workflow; they remain a historical-review exercise.

## Working with the reconciliation screen

**Accounts → Reconciliations** first opens the stored report list, including drafts,
approved three-way reports and original bank/firm-wide records across all banks. Search by
bank/date/staff, filter by bank or scope and status, and use pagination to reach older records.
The register has no recent-history cutoff. **Continue** and **View report** use the same button size; Continue remains yellow. **Continue** opens a current three-way draft
in Review; **View report** opens approved figures read-only. Original-format records remain
viewable and downloadable in their original format; original-format drafts are not converted
or relabelled as three-way reports. Start a new report to prepare a three-way statement.

**New reconciliation** starts **Statement → Match → Review → Finalise**. Select one or more
banks, or **All active client banks**, and one shared cutoff in Statement. Existing three-way
reports for selected banks at that cutoff are loaded; unsaved work is preserved when adding
another bank. New-period selection clears the previous period's selections. Original approved
reports remain immutable and retain their existing bank/date identity.

Choose multiple statement files together, assign each file to an account before upload, and
check account identity and GBP currency. Each selected account needs a corresponding retained
statement or earlier import before Match, Review or Finalise becomes available. PDFs can support
an account with no transactions to import. A failed file stays in the queue with its error;
successful uploads remain retained and are not re-uploaded on retry. Remove a queued file if it
is not required. Retained-file checkboxes share the filename row; original files remain in the
formal report archive rather than having download buttons in this preparation flow.

Match starts with the filter/search panel (date, amount and matter controls expand under More filters) and lists imported transaction entries across the
selected banks. Filenames are omitted from this list; each row identifies its bank. The default
date window runs after that bank's most recent earlier approved reconciliation or verified
opening, through the selected cutoff. With neither, all imported entries through the cutoff
are shown. All statuses are included. Earlier/later entries remain reachable through date
filters/Show all dates and are still considered by the unchanged reconciliation calculations.

Exact suggestions have an amber **Suggested match** label; confirmed matches have a green **Matched** label. Suggestions do
not create a match until confirmed. Bulk confirmation keeps the existing one-to-one checks,
locks and audit operations and commits atomically across the selected banks: failure for one
bank rolls back that confirmation batch. Matching never allocates a posting to a different bank.

Review and Finalise retain separate balances, notes, drafts and approval archives for each bank.
Use the bank buttons to switch between them; save and approve each report separately. The
multi-bank selection and unfinished upload queue remain in this login's workspace, not a new
financial database model or a separately stored combined reconciliation report. Saved bank
reports remain independently accessible in the register.
Opening and closing balances appear in separate sections in Review. An unverified opening shows the setup form. A verified opening shows a summary and an explicit Correct verified opening action for nominated approvers. Approved
reports show stored opening evidence, without offering live opening setup. Known discrepancies
disable approval with an explanation; the server still rechecks saved evidence and controls.
**Back** returns to the list. Current work appears alongside stored reports with Draft status; unsaved work is labelled Not yet saved or Unsaved changes. An edited stored draft appears once, and Continue restores the retained inputs and pending files without discarding them. Choosing another report asks before discarding unsaved inputs.

Unsaved report inputs and the selected report remain in this browser tab's current login
while visiting another workspace or report. Returning opens the list; choose the yellow **Continue** button on the current Draft row. **Save progress** before closing, refreshing or signing out. This saves incomplete inputs on the existing reconciliation record; use **Save three-way draft** after calculation before finalising. Reloading is warned about but is not a draft-saving mechanism. Starting a
new reconciliation or switching bank/date asks before discarding unsaved work. No financial
draft is written to browser local storage.

Errors receive focus beside the relevant action. Unallocated and negative opening balances
link to their matters in a new tab and prevent verification. On narrow screens the controls
wrap and supporting schedules scroll horizontally.

**Preview printable statement** opens the saved statement for printing; approved previews
read the exact original HTML from the verified archive. The evidence ZIP and previous
approval versions remain available. New reports use readable staff names, dates, currency,
Yes/No and empty-schedule labels. Existing approved archives are never reformatted.

## Legal cashier's reconciliation workflow

The formal workflow requires both Banking access and the existing **Run reports** permission.
Opening verification, formal approval and reopening require an explicitly assigned reconciliation-approval permission. An administrator must assign it to a category used by the firm’s nominated COFA/manager signatories; payment authority or administrator status alone does not grant it.
Accounts users without Run reports retain the same Statement/Match controls under Accounts → Reconciliations. Their existing import endpoint and permissions remain in use; retained attachments, formal Review and Finalise remain protected. No report access is granted by matching.

1. Open **Accounts → Reconciliations**. Choose the bank and statement closing date. In **Statement**, select an existing import or upload CSV/OFX/QFX. Uploaded originals are retained; exact repeat files link the existing batch. Read bank identity/currency warnings. PDF attachments are supporting evidence only.
2. Selection/import opens **Match** with all entries from the selected statements. A proposed exact match requires a unique same-bank, same-day, same signed amount posting and bank entry, explicit external classification and consistent captured bank evidence. Conflicting nonblank payment references, overlapping imports and ambiguous candidates require review. Nothing is matched until **Confirm exact match** or **Confirm all exact matches** is clicked. Bulk confirmation covers the whole selected statement set, including rows hidden by filters; the server rechecks all bank-account competitors and rejects stale evidence atomically.
   Search description, reference or associated matter; filter status, receipt/payment direction, date range, amount and matched/exact matter. Results use one vertically scrolling list. Filters never change financial totals or manufacture uniqueness. Click the row’s match status to open the match menu, which starts with date, direction and amount filters. Confirm an eligible posting or cancel a confirmed match; the menu’s **Audit trail** retains the existing matching history. Amount, direction and bank must agree. Matching retains existing audit, permission, version and period controls.
3. Review overlapping imports. A duplicate can be confirmed only against an identical,
   already matched original on the same bank, with an evidence explanation. The duplicate
   is retained and audited. Restore it for review if necessary. Simply ignoring an
   unexplained line does not remove it from the formal reconciliation's review issues.
   An ordinary ignored line also has **Restore for review**; restored lines use the same
   version, period and permission checks as existing bank corrections.
4. Continue to **Review** within the same workflow. Verify the opening once if needed.
   Enter the verified statement closing balance and its source reference (filename, date
   range and closing page). The application does not independently authenticate that figure.
5. Calculate the three-way balances. Inspect the cashbook, individual client balances,
   unallocated balances, outstanding receipts/payments and unmatched bank transactions.
6. For each genuine outstanding timing item, enter its explanation and evidence. Recalculate.
   Only individually explained items adjust the bank balance. Unmatched statement entries
   never reduce a difference. If a previously selected item has cleared, clear timing
   selections, review the remaining items and recalculate.
7. Resolve both differences and every review issue using existing authorised posting,
   reversal and bank-correction controls. Notes do not override unresolved issues.
8. Save the draft to enter **Finalise**. An authorised approver reviews the saved figures and schedules, then
   selects **Finalise reconciliation**. Approval recalculates and refuses changed source evidence until the draft is
   refreshed and saved. It also refuses nonzero differences or unresolved review issues.
9. Download the formal reconciliation. Approved downloads contain immutable HTML and JSON
   evidence in the existing hash-linked archive. Preparation/approval details are included.
   Approval history gives access to earlier versions. Legacy reports retain their original
   format and are not labelled as approved three-way reconciliations.
10. To correct an approval, reopen with a reason; reopen any additional controlling firm
    or bank periods using existing procedures. Correct, refresh, save and reapprove.
    Previous archives remain accessible. Reopening one bank reconciliation does not bypass
    a separate firm-wide lock.

Existing EOM packs and legacy report APIs retain their previous format; they are not the formal three-way statement. Use the Accounts reconciliation workflow and its archived schedules for three-way review.

Bank statements and matter evidence use an inclusive reconciliation day; ledger recognition
uses the existing UTC cutoff. A later-clearing match does not remove a timing item from an
earlier reconciliation. Each bank is calculated separately. Grouped matching is deferred;
the existing one-to-one uniqueness constraint remains intact.

## Independent professional validation exercise

Use a disposable installation with synthetic clients and no real bank connection.
Amounts below are pounds. New postings use their actual approval/recognition date. For a manual exercise, record and verify the opening at the close of D, then enter subsequent activity on the following day. For an immediate or historical simulation, use a controlled disposable fixture with seeded recognition dates (as the regression tests do); the normal posting screen does not backdate entries. Do not bypass period controls on an installation holding financial records. Preserve source evidence and independently calculate the expected
figures before using Canary. Let D be the opening closing date, with all subsequent movements
in the following open period. Choose distinct actual dates within that period.

Opening client schedule: Matter A £700, Matter B £300. Cashbook £1,000; verified bank statement
£800; an outstanding £200 receipt attributable to A is already included in A's £700. Represent
that breakdown as A opening £500 plus A external outstanding receipt £200, and B opening £300.
Verify the opening with that receipt and its evidence; do not record another receipt at cutover.

Subsequent activity:

| Activity | Cashbook effect | A balance | B balance |
|---|---:|---:|---:|
| Opening | £1,000 | £700 | £300 |
| A receives £500, matched to statement | +£500 | £1,200 | £300 |
| B pays £100 by an unpresented cheque | −£100 | £1,200 | £200 |
| Internal allocation A to B £150 | £0 | £1,050 | £350 |

Expected statement closing balance £1,300. With individually verified opening receipt +£200
and cheque −£100, adjusted bank = £1,400; cashbook = £1,400; client total = £1,400; both
differences = £0. Internal allocation must have no bank-match requirement. Confirm approval,
download the archive and compare every schedule against the independent calculation.

Then exercise these variations on copies or through authorised reopening:

- Add an unexplained £25 bank charge and change closing balance to £1,275. Expected
  bank-to-cashbook difference **−£25**, cashbook-to-ledger **£0**, unmatched charge visible,
  approval blocked. Ignoring the charge must not cure it.
- Leave the cheque explanation blank. It must not adjust the bank automatically; approval
  remains blocked. Restore the explanation and recalculate.
- Clear the £200 receipt on a later statement date. The earlier report must still show it
  outstanding; the later report must not. Download the earlier archive again byte-for-byte.
- Reverse the cancelled, unpresented £100 payment through the normal reversal workflow.
  Cashbook and client total become £1,500; only the £200 receipt remains outstanding.
  The reversal is not another bank payment. Clear obsolete timing selections and refresh.
- Make an actual client-to-office payment. Only its client-bank payment changes this
  cashbook; match it to a real statement payment, without double-counting the office leg.
- Create a second client bank with £400 and its own verified opening and statement.
  Nothing from that account may offset a discrepancy in the first account.
- Import the same file twice in the full workflow (links the existing batch without adding rows); then an overlapping file with altered bytes
  (flagged, not silently accepted). Review a genuine duplicate against a matched original
  and confirm that both the duplicate decision and original remain in the evidence.
- Create two eligible receipts with identical amounts. Suggestions must remain ambiguous;
  neither is matched without explicit selection and confirmation.
- Use a disposable diagnostic database to simulate a £50 matter-side amount inconsistency
  while keeping captured bank evidence unchanged. Expected cashbook-to-ledger difference
  **£50** and a specific review issue. Never perform this corruption test on an installation
  holding financial records. PostgreSQL must reject direct changes to approved bank evidence.
- Exercise missing bank allocations, negative clients and ambiguous legacy records. All
  must be surfaced, with approval blocked rather than amounts quietly omitted or netted away.
- Attempt approval without permission, during a conflicting operation, with a stale draft,
  and after source evidence changes. Verify rejection, audit history and transaction rollback.
- Reopen and correct an approved report. Confirm the earlier archive survives unchanged and
  the subsequent approval is a new version linked to its reopening reason.

The reviewing legal cashier/accountant should sign off the accounting interpretation,
opening source evidence, real statement formats, printed report readability, permissions and
correction procedures. Automated results support that review; they do not establish compliance.


## Statement preparation and retained evidence

The reconciliation date starts at the user's local calendar day. Confirm it against the statement closing date. A new opening has no assumed date: choose the verified cutover date at end of day, on or before the reconciliation date. An existing verified opening date is shown automatically. Opening setup is not repeated for every reconciliation.

Within Accounts → Reconciliations, select the bank, choose a statement file and its upload purpose:

- **Import transactions and retain original:** CSV, OFX or QFX goes through the existing Banking importer. An exact previously imported file links its existing batch without adding rows. Overlapping imports still require duplicate review. Matching remains one-to-one and always requires confirmation.
- **Attach evidence only:** retain a PDF or data file without creating bank transactions. Upload scanning follows the deployment's existing policy. Files are limited to 10 MB each, with up to 20 selected files and 50 MB per report.

Select the retained files supporting this report. A statement reference is a description identifying the filename, period and relevant page; it is not an upload or payment reference. Confirm the closing balance manually. Imported transaction dates are displayed as a range, not assumed to be the statement period or used to set the balance/date silently.

Continue through **Match → Review → Finalise** without leaving the workflow. Draft inputs and selected files survive navigation in the same login. Accounts → Transfers retains internal matter transfers; Accounting reports → Bank exports contains EOM and Xero tools; there is no separate Banking matching screen. Recalculate and save after matching or changing evidence; approve only after reviewing discrepancies. Approved ZIP archives include the exact selected originals under `statements/`, with their hashes recorded in the manifest. Older approved archives are never regenerated.

Uploads are retained at bank level independently of an unsaved report. Deselecting a file removes it from the draft selection, not from the bank evidence library or earlier approval archives. To correct approved evidence, reopen with a reason, select the replacement file, save and approve a new version. Retained files are append-only. No automatic classification, posting or balance verification is inferred from an attachment.

## Scope and limitations of exact matching

The workflow reuses existing statement imports, ledger pairs and audited matching services. It adds no separately maintained cashbook or duplicate posting table. Every match remains one-to-one. Candidate generation considers all imports for the bank, including unselected and ordinarily ignored competing entries, and all eligible postings through the reconciliation date. Entries after the cutoff are visible but cannot be newly matched in that historical view. Confirmed duplicate entries retain their original record and explanation. Current matching state is operational; an approved formal report and its originals remain immutable.

Exact matching is deliberately conservative: a different transaction date, conflicting reference, unclassified legacy posting or inconsistent captured bank evidence needs manual review. It cannot verify the correct client or purpose just from amount/date. Description and matter text aid search/manual review; they do not override ambiguity. Grouped matching remains deferred. The current API loads complete matching candidates before rendering the scrolling list, so very large bank histories need performance evaluation with representative production volumes.

Selected imports identify the workspace and supporting report evidence, not the accounting calculation boundary: the formal report still considers the entire selected bank through its cutoff. Unselected unexplained lines remain review issues. A CSV's last transaction date and recorded balance are hints available only through an explicit action; confirm them against the actual closing statement. Matching does not create missing ledger transactions or classify historical data.

### Match menu and reconciliation continuity

Each statement row has a clickable match status. **Suggested match** is a suggestion awaiting explicit confirmation; **Matched** is a confirmed link. The menu starts with the bank entry's date, direction and amount and shows available postings on that bank. Broaden the filters to investigate date/reference differences. Different amounts or directions remain visible when requested but cannot be matched. Open the matter and use the existing authorised correction/reversal process if a ledger posting is wrong; matching never edits the ledger. Cancel a confirmed match before replacing it. Matching history is available under **Audit trail** inside the menu.

Review displays the preceding formal reconciliation's closing balances, subsequent cashbook movements and any continuity difference. The cashbook remains calculated from verified opening and posting evidence; the prior report does not replace those records. The saved report records its predecessor's identity, version and evidence hash. Approval rechecks that evidence, and a reopened or inconsistent preceding report prevents the new chain being approved. Older approved reports and archives are not rewritten.

Only explanations approved on the preceding reconciliation, for the same still-outstanding postings and amounts, are carried into a new draft. Cleared items are omitted. The cashier must review the explanations and verify the new statement closing balance; it is never copied from the previous closing figure. Existing drafts retain their own saved timing selections.

When no active client banks exist, the selection screen says so and offers **All listed client banks** for historical accounts. It does not reactivate accounts. Otherwise **All active client banks** selects active accounts and leaves individually selected inactive accounts alone.


### Matching progress and finalisation

Match shows every filtered entry in one vertically scrolling list, without entry pagination. Clear filters remains beside the main search/filter fields when More filters is expanded. Above the list, progress bars show confirmed matched and unmatched entry counts and gross transaction values for the reconciliation period across all selected banks. Receipts and payments are added as positive amounts so they do not cancel. Unconfirmed exact suggestions, ambiguous entries and possible duplicates remain unmatched. Confirmed duplicate imports are excluded and shown separately. Display filters do not change these progress totals or reconciliation balances.

Back sits on its own row above the workflow heading. Review and Finalise use a compact bank/date context instead of the repeated uncalculated balance panel. Review separates Opening balances from Closing balances; migration opening controls no longer sit behind a disclosure.

Finalise lists known blockers and links back to Review or matching. Missing calculations/saved drafts, unsaved report or opening changes, missing opening evidence, nonzero differences and report issues prevent finalisation. Once the saved draft has no blockers, Finalise reconciliation uses the existing version-checked approval endpoint and archives the approved report. The server remains authoritative for permissions, period locks, evidence changes and accounting integrity. Report documents and approval history remain available, and approved reports retain their reopening controls.

Finalise also shows a Resolved panel for completed statement, opening, saved-calculation and accounting checks. Balance agreement and review checks are reported from the current saved report only; editing inputs removes those completed claims until saved again. The finalise button stays visibly grey and disabled while blockers remain. Opening balances have a blue top border; closing balances retain their contrasting highlight.

The matching confirmation action counts only suggestions awaiting confirmation. With no pending suggestions it is grey and reads All entries matched (when the period is fully matched) or No exact matches to confirm. Previously confirmed matches persist across visits and repeated selection of retained statements. Finalise fetches current matching for its selected bank/date: it explicitly ticks All bank statement entries matched only for a non-empty period with all non-duplicate entries confirmed. Pending suggestions, ambiguous or unexplained entries block finalisation; failed/loading checks cannot report success. Legitimate outstanding cashbook timing items remain separate from bank statement matching.


## Preparation, sign-off and account coverage

The register now shows every configured client bank’s last approved cutoff, next due date (35 days later), overdue/never-reconciled position and drafts. Inactive banks remain visible and require a closure/remaining-obligations review; firm-wide historic reports are not silently assigned to individual banks. The dashboard covers configured client bank accounts, not a certification that the firm’s complete account inventory is present. Current means within the cutoff-based interval, not professional approval of the underlying work.

Save progress persists statement selections, closing inputs, notes, timing explanations and unverified opening inputs. It does not verify an opening, calculate final figures or approve a report. Upload queued files before saving: a browser file selection cannot be restored after closing a tab. Each selected bank is saved separately; if a later bank fails, earlier successful saves remain available. The server enforces versions and period locks. An unfinished earlier preparation blocks a later approval chain. Neither the old approval endpoint nor a report download can treat incomplete preparation as a completed financial report.

New approvals require a retained statement original, including a PDF for an empty period. A typed reference or selected transaction import without a retained original is insufficient. Existing approved reports remain accessible unchanged; correcting an old draft or reopening an approval must meet the current requirements. Retaining a file does not authenticate its identity, date coverage or balance: the cashier must check these against the bank source.

New report presentation sorts cashbook movements chronologically, with deterministic same-day ordering, opening and closing figures, and a running balance. Client names/matter descriptions are captured for the report. Negative client balances appear separately with independent debit/credit subtotals and still block approval. The underlying cashbook calculation and stored historical evidence remain unchanged; original approval archives are never regenerated. New archives use presentation renderer version 4; versions 1–3 remain readable and verifiable.

Matching labels now say Suggested match until explicitly confirmed. If bulk confirmation would include suggestions hidden by display filters, the cashier must acknowledge the hidden count before the confirmation request is sent.

The permission migration grants reconciliation approval to nobody automatically, including administrators. In Admin Settings → Users, create/edit a permission category for nominated signatories, enable Approve reconciliations — nominated COFA/manager, and assign the appropriate users. They also need the existing banking/report access necessary to review the complete evidence. Category changes are audited. The controlled disposable test fixture explicitly nominates its synthetic approver; Lab/practice users are not silently nominated.

## Operational acceptance and retention record

Before professional acceptance, record: the complete account inventory and closure reviews; named eligible signatories and tested access; independent opening/closing source verification; timing-item and wrong-matter exercises; representative real bank-file formats; actual workstation/browser and assistive-tool checks; transaction-volume expectations and measured response times; backup ownership, schedule, access restrictions, off-machine copies, and a successful restoration of original approvals and statement files. Record the reviewer, date, evidence location and outcome for each item.

Keep accounting records securely for the applicable retention period (the SRA Accounts Rules require at least six years). There is no automatic evidence deletion in this workflow. Retention remains an operational responsibility: an immutable application archive does not by itself establish secure backups or a working restoration process. Do not claim professional or regulatory sign-off from automated tests alone.

Reconciliation review safeguards:

- New approvals cannot use a cutoff after today's UK accounting date. Previously approved evidence is retained unchanged; any future-dated approval is flagged for investigation in account coverage rather than counted as current.
- Review loads the preceding reconciliation before Calculate or Save is enabled. Calculation locks remain in place while evidence is assembled and are released before read responses are returned.
- Save progress checks the server after an interrupted response. It accepts recovery only when the expected next version and all submitted preparation inputs agree. Otherwise local inputs remain available, with explicit check/reload controls; reloading requires confirmation.
- The report register comes first; account coverage is a secondary expandable panel. The match dialog restores keyboard focus when closed. Verified opening balances and migration outstanding receipts/payments are visible without entering correction mode, using the retained opening evidence rather than today's client totals.


### Transaction dates and late entries

For actual ledger postings, enter **Transaction date** as the day the money was
received or paid. It defaults to today's UK calendar date. A 31 January receipt
entered on 5 February belongs in the 31 January reconciliation; **Audit dates**
in the matter ledger still shows the real entry and approval times. Ledger Excel
exports include the accounting date and separate entry/approval timestamps.
The two sides of a posting and its bank evidence record the same accounting date
in the existing atomic transaction. No separate cashbook is maintained.

Only open periods can receive dated postings. Both the existing entry/approval
period guard and the transaction-date guard apply. Backdating cannot change a
verified opening balance. A backdated client payment must have sufficient funds
at each daily closing balance from that date onward, both on the matter overall
and on the selected bank; a later receipt cannot fund an earlier debit.

For an anticipated payment that has now occurred, use **Amend**, supply the actual
transaction date and bank details, then approve using the existing controls.
Leaving the transaction date blank uses the approval date. The anticipated due
date is never automatically treated as an accounting date. These checks run
again at approval. Approved dates cannot be edited; reversals retain their
current correction date and do not silently inherit an original backdated date.

Existing postings are not backfilled or reclassified. Their previous recognition
cutoffs and approved report archives remain intact. Correcting a historic record
or verified migration baseline still requires professional review and the
existing controlled correction/reopening process.

## Self-contained Accounts workspace

The top tabs are Work queue, Exceptions, Office ledger activity, Client cashbook,
Reconciliations, Transfers and Accounting reports. They use the same light-blue tab
treatment as User Settings and Admin Settings, within the white content panel,
and support arrow keys, Home and End. On narrow screens the tabs wrap while the
selected workspace scrolls vertically.

- **Work queue:** outstanding posting and invoice approvals, with matter lookup.
- **Exceptions:** shows actual exceptions; empty categories do not occupy the page.
  Negative balances remain a diagnostic for inconsistent or migrated records even
  though ordinary posting controls prevent new overdrafts.
- **Office ledger activity:** office postings with date range, approval status and
  search controls. Client-only postings are excluded; a linked client/office transfer
  shows its office side. Open the matter ledger to inspect the complete posting.
  Individual client ledgers remain within their matters, and the combined ledger
  activity report remains available under Accounting reports.
- **Client cashbook:** a read-only schedule derived from verified opening balances
  and the captured bank-side evidence on approved, non-anticipated postings. No
  duplicate cashbook posting or new cashbook database model is introduced. Internal
  matter allocations with zero bank movement are excluded; book corrections remain
  visible. One bank is selected at a time, defaulting to an active default bank or
  another active bank when available. Current balance means the recorded cashbook
  balance as of today, not a live bank balance. Opening and closing rows frame the
  transaction list. Date filters change the displayed period; search and direction
  filters hide rows without changing running balances. Clearing filters preserves
  the selected bank. CSV export contains the displayed entries and their audit dates.
  Click a transaction description to inspect its accounting and audit details or
  open its matter ledger. Matching status, statement balances and reconciliation
  actions belong in Reconciliations and are omitted from the cashbook.
  Missing opening evidence, ambiguous historical postings, unallocated balances and
  inconsistencies produce one compact provisional-balance notice. **Review in
  Exceptions** opens current integrity findings for that bank and period; **Back to
  cashbook** preserves that selection. Findings can be refreshed after authorised
  corrections and remain protected by the same complete-bank access checks. Nothing
  is silently classified or treated as verified.
- **Reconciliations:** the existing draft and historic register, Statement → Match →
  Review → Finalise workflow and original immutable archives. Start and continue
  reconciliations here; visiting other Accounts tabs preserves the existing workspace.
- **Transfers:** existing internal matter journal controls.
- **Accounting reports:** client/office balances, billing, aged debt, exceptions,
  accountant pack and ledger activity. Bank exports contains existing EOM and Xero
  tools. General Reports retains time, WIP, matters and events reporting.

A cashbook request that includes restricted matters is refused in full; no partial
firm balance is shown. The bank selector remains available to choose another
authorised bank.

Navigation does not grant permissions. Report-only users see Accounting reports
within Accounts with their existing matter/fee-earner scope; they do not receive
cashbook, banking or approval access. Cashiers without Run reports retain matching
and their existing export tools, but cannot prepare/view formal three-way reports.
Reconciliation approval still requires its separate permission. Existing API routes,
audit records, period locks, corrections and approved snapshots are unchanged.
