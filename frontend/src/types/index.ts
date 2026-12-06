/** Frontend API / domain types. Prefer importing from this barrel. */

export type { TokenResponse, UserPublic, CalendarView, TaskLayout, TaskSortKey, MainMenuSortKey, ContactsSortKey, CaseStatusFilter, SortDir, UserUiPreferencesOut, ChangePasswordResponse, ForgotPasswordResponse, AdminSendPasswordResetResponse, UserAppearanceOut, Verify2FASessionResponse, AdminUserPublic, WebAuthnCredentialOut, UserPermissionCategoryOut, LedgerPermissionsOut, UserSummary, AdminAuditEvent } from './auth'
export { userIsMasterRecovery, userCanAccessAdminConsole, userCanAccessAccountsWorkspace, userCanRunReports, userIsCashierAccountsHome } from './auth'
export type { UserCalDAVStatusOut, UserCalDAVProvisionOut, CalendarEventOut, CalendarCategoryOut, UserCalendarListItem, CalendarDirectoryRow, CalendarShareOut, CalendarEventTemplatePickOut } from './calendar'
export type { LetterheadStyle, MergeCodeCatalogOut, MergeCodeCatalogImportResult, FirmSettingsOut, ClientAccountReconciliationOut, ReconciliationPreviewOut, AccountantPackSectionOut, AccountantPackPreviewOut, PrecedentCategoryOut, PrecedentCategoryFlatOut, PrecedentOut, EmailIntegrationSettingsOut, CaseSourceOut, AdminDeployUpdateCheckOut, AdminStorageCategoryOut, AdminStorageDeploymentComponentOut, AdminStorageOut, AdminDeployTriggerOut, AdminDeployComposeJobOut, SmtpNotificationSettingsOut } from './firm'
export { GLOBAL_PRECEDENT_SCOPE } from './firm'
export type { MatterSubTypeMenuOut, MatterSubTypeOut, MatterHeadTypeOut, MatterMenuItemOut, CaseWorkflowStatus, CaseOut, CaseAccessRuleOut, CasePropertyUK, CasePropertyTenure, CasePropertyPayload, CasePropertyDetailsOut, MatterSubTypeStandardTaskOut, MatterSubTypeEventTemplateOut } from './case_matter'
export { isQuoteWorkflowStatus, formatCaseStatusLabel, stripCaseNumberPrefix, displayCaseNumber, caseHasRevokedUserAccess } from './case_matter'
export type { FeeScaleLineKind, FeeScaleAmountKind, FeeScaleOut, FeeScaleLineOut, FeeScaleCategoryOut, FeeScaleBandRowOut, FeeScaleBandSetOut, FeeScaleDetailOut, QuotePreviewLineOut, QuotePreviewCategoryOut, QuotePreviewOut, QuoteDraftLine, QuoteDraftCategory } from './fee_scale'
export type { CaseInvoiceLineOut, CaseInvoiceOut, CaseInvoicesOut, CaseInvoiceLineCreate, CaseInvoiceCreate, BillingLineTemplateOut, InvoiceBillingDefaultsUser, InvoiceBillingDefaultsOut, LedgerEntryOut, LedgerAccountSummary, LedgerOut, LedgerPostCreate } from './ledger'
export type { FinanceItemTemplateOut, FinanceCategoryTemplateOut, FinanceTemplateOut, FinanceItemOut, FinanceCategoryOut, FinanceOut } from './finance'
export type { CaseNoteOut, CaseTaskPriority, CaseTaskOut, CaseTimeEntryOut, TaskMenuRow } from './tasks'
export type { FileSummary, CaseEmailDraftM365AttachmentOut, CaseEmailDraftM365Out, CaseEmailComposeHandoffOut, OutlookPluginPendingComposeHandoffOut, CaseEmailMailtoOut } from './files_mail'
export type { ContactOut, ContactMergePreviewOut, ContactMergeOut, CaseContactOut, MatterContactTypeOut } from './contact'
export type { CaseEventOut, CaseEventsOut } from './events'
export type { DocusignIntegrationSettingsOut, DocusignTemplateOut, DocusignStaffOptionsOut, DocusignMenuRowOut, DocusignSigningRecipientOut, DocusignSigningRequestOut, DocusignSendRecipientIn, PortalDocusignSigningOut } from './docusign'
export type {
  CaseraIntegrationSettingsOut,
  CaseraOrderProductOut,
  CaseraOrderOut,
  CaseraSearchesSummaryOut,
  CaseraConveyancingDetails,
  CaseraPrefillOut,
  CaseraAvailableProductOut,
  CaseraAvailablePackOut,
  CaseraCreateOrderOut,
  CaseraSearchFileSummary,
} from './casera'
export type { CanarySignSendRecipientIn, CanarySignFieldOut, CanarySignRecipientOut, CanarySignSigningRequestOut, CanarySignAcroFormFieldOut, CanarySignMailState, CanarySignMailOut, CanarySignRecipientDeliveryOut, PortalCanarySignOut, PortalClientActionItemOut, PortalClientActionsOut, PortalCanarySignExchangeOut } from './canary_sign'
export type { PortalFormSubmissionSummary, QuotePortalDeliverySummary, QuotePortalDeliveryOut, QuotePortalSendPreflightOut, PortalQuoteDeliveryViewOut, PortalQuoteExchangeOut, PortalFormExchangeOut, PortalGrantSummaryOut, PortalAuthOut, PortalSessionOut, PortalFileOut, PortalBrowseOut, PortalFormFieldType, PortalFormTemplateFieldIn, PortalFormTemplateFieldOut, PortalFormTemplateOut, PortalFormTemplateDetailOut, PortalFormSubmissionOut, PortalFormFieldOut, PortalFormPendingOut, PortalFormDetailOut, CasePortalActivityOut, CasePortalStaffUserOut, CasePortalNotificationSettingsOut, CasePortalShareStatusOut, CasePortalPreviewContactOut, CasePortalPreviewOut, CasePortalNotifyFilesOut, ContactPortalNotificationPrefsOut, ContactPortalAccessOut, ContactPortalAccessCreateOut, ContactPortalGrantOut, ContactPortalGrantCreateIn, CasePortalFolderShareContactOut, MatterPortalAccessOut, MatterPortalAccessCreateOut, CasePortalFolderAccessGrantOut } from './portal'
export { PORTAL_ALERTS_NOT_CONFIGURED_MSG } from './portal'
