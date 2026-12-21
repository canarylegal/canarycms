"""ORM models, split by domain. Import from ``app.models`` as before."""

from __future__ import annotations

from app.db import Base

from app.models.auth import (
    TotpReplayState,
    UserRole,
    UserPermissionCategory,
    User,
    RoundcubeSsoTokenUse,
    PasswordResetToken,
    AuthRateLimitEntry,
    WebAuthnChallenge,
    WebAuthnCredential,
)

from app.models.calendar import (
    UserCalendar,
    UserCalendarShare,
    UserCalendarSubscription,
    UserCalendarCategory,
    CalendarEventCategory,
    CalendarEventEmailAlertSubscription,
    CalendarEventNotificationSent,
)

from app.models.case_matter import (
    MatterHeadType,
    MatterSubType,
    MatterSubTypeMenu,
    CaseStatus,
    CaseLockMode,
    CaseAccessMode,
    MatterContactTypeConfig,
    Case,
    CaseSource,
    CaseQuoteSnapshot,
    CaseReferenceCounter,
    CasePropertyDetails,
    CaseAccessRule,
    UserTeamMember,
    CaseSupportMember,
)

from app.models.firm import (
    LetterheadStyle,
    PrecedentKind,
    PrecedentCategory,
    FirmSettings,
    ReconciliationStatus,
    ClientAccountReconciliation,
    MergeCodeCatalog,
    Precedent,
    EmailIntegrationSettings,
    SmtpNotificationSettings,
)

from app.models.firm_module import (
    FirmModuleCaseState,
    FirmLifecycleOutbox,
)

from app.models.fee_scale import (
    FeeScale,
    UserFeeScaleFavorite,
    FeeScaleLineKind,
    FeeScaleAmountKind,
    FeeScaleVatTreatment,
    FeeScaleCategory,
    FeeScaleBandSet,
    FeeScaleBandRow,
    FeeScaleLine,
)

from app.models.portal_contact import (
    ContactType,
    Contact,
    ContactPortalAccess,
    MatterPortalAccess,
    ContactPortalGrant,
    CasePortalStaffRecipient,
    PortalActivityEvent,
    QuotePortalDeliveryStatus,
    QuotePortalDelivery,
    PortalLoginOtp,
    MailPluginAuthCode,
    MailPluginHandoff,
    CaseContact,
    CaseDocsView,
)

from app.models.portal_forms import (
    PortalFormFieldType,
    PortalFormSubmissionStatus,
    PortalFormTemplate,
    PortalFormTemplateField,
    PortalFormSubmission,
)

from app.models.files_tasks import (
    FileCategory,
    File,
    FileEditSession,
    FileEditLockRequest,
    AuditEvent,
    CaseNote,
    CaseTaskStatus,
    CaseTaskPriority,
    MatterSubTypeStandardTask,
    CaseTask,
    CaseTimeEntryStatus,
    CaseTimeEntry,
)

from app.models.ledger import (
    LedgerAccountType,
    LedgerDirection,
    LedgerAccount,
    LedgerEntry,
)

from app.models.bank import (
    FirmBankAccount,
    BankStatementImport,
    BankStatementLine,
    BankReconciliation,
    ClientAccountEom,
    CaseInvoiceAllocation,
    InterMatterJournal,
    XeroIntegrationSettings,
    XeroJournalExport,
)

from app.models.finance import (
    FinanceCategoryTemplate,
    FinanceItemTemplate,
    FinanceCategory,
    FinanceItem,
)

from app.models.events import (
    MatterSubTypeEventTemplate,
    CaseEvent,
)

from app.models.invoice import (
    InvoiceSeq,
    BillingSettings,
    BillingLineTemplate,
    CaseInvoice,
    CaseInvoiceLine,
)

from app.models.signing import (
    DocusignDocumentTier,
    DocusignSignatureLevel,
    DocusignSigningStatus,
    DocusignRecipientStatus,
    DocusignIntegrationSettings,
    DocusignSigningRequest,
    DocusignSigningRecipient,
    CanarySignStatus,
    CanarySignRecipientStatus,
    CanarySignOrderMode,
    CanarySignFieldType,
    CanarySignAuditEventType,
    CanarySignRequest,
    CanarySignRecipient,
    CanarySignField,
    CanarySignAuditEvent,
)

# Commercial persistence (Casera / HMLR / search / DocuSign tables).
# New DDL: canary-commercial module migrations - see app.commercial_models.
from app.models.casera import (
    CaseraIntegrationSettings,
    CaseraCaseLink,
    CaseraOrder,
    CaseraOrderProduct,
    CaseraWebhookEvent,
)

from app.models.hmlr import (
    HmlrIntegrationSettings,
    HmlrCaseLink,
    HmlrOrder,
)

from app.models.search_integration import SearchIntegrationSettings

from app.models.commercial_funds import CommercialFundsSettings

__all__ = [
    'Base',
    'UserRole',
    'UserPermissionCategory',
    'User',
    'RoundcubeSsoTokenUse',
    'PasswordResetToken',
    'AuthRateLimitEntry',
    'WebAuthnChallenge',
    'WebAuthnCredential',
    'UserCalendar',
    'UserCalendarShare',
    'UserCalendarSubscription',
    'UserCalendarCategory',
    'CalendarEventCategory',
    'CalendarEventEmailAlertSubscription',
    'CalendarEventNotificationSent',
    'MatterHeadType',
    'MatterSubType',
    'MatterSubTypeMenu',
    'CaseStatus',
    'CaseLockMode',
    'CaseAccessMode',
    'MatterContactTypeConfig',
    'Case',
    'CaseSource',
    'CaseQuoteSnapshot',
    'CaseReferenceCounter',
    'CasePropertyDetails',
    'CaseAccessRule',
    'UserTeamMember',
    'CaseSupportMember',
    'LetterheadStyle',
    'PrecedentKind',
    'PrecedentCategory',
    'FirmSettings',
    'FirmModuleCaseState',
    'FirmLifecycleOutbox',
    'ReconciliationStatus',
    'ClientAccountReconciliation',
    'MergeCodeCatalog',
    'Precedent',
    'EmailIntegrationSettings',
    'SmtpNotificationSettings',
    'FeeScale',
    'UserFeeScaleFavorite',
    'FeeScaleLineKind',
    'FeeScaleAmountKind',
    'FeeScaleVatTreatment',
    'FeeScaleCategory',
    'FeeScaleBandSet',
    'FeeScaleBandRow',
    'FeeScaleLine',
    'ContactType',
    'Contact',
    'ContactPortalAccess',
    'MatterPortalAccess',
    'ContactPortalGrant',
    'CasePortalStaffRecipient',
    'CaseNotificationAudience',
    'StaffAppNotification',
    'PortalActivityEvent',
    'QuotePortalDeliveryStatus',
    'QuotePortalDelivery',
    'PortalLoginOtp',
    'MailPluginAuthCode',
    'MailPluginHandoff',
    'CaseContact',
    'CaseDocsView',
    'PortalFormFieldType',
    'PortalFormSubmissionStatus',
    'PortalFormTemplate',
    'PortalFormTemplateField',
    'PortalFormSubmission',
    'FileCategory',
    'File',
    'FileEditSession',
    'FileEditLockRequest',
    'AuditEvent',
    'CaseNote',
    'CaseTaskStatus',
    'CaseTaskPriority',
    'MatterSubTypeStandardTask',
    'CaseTask',
    'CaseTimeEntryStatus',
    'CaseTimeEntry',
    'LedgerAccountType',
    'LedgerDirection',
    'LedgerAccount',
    'LedgerEntry',
    'FirmBankAccount',
    'BankStatementImport',
    'BankStatementLine',
    'BankReconciliation',
    'ClientAccountEom',
    'CaseInvoiceAllocation',
    'InterMatterJournal',
    'XeroIntegrationSettings',
    'XeroJournalExport',
    'FinanceCategoryTemplate',
    'FinanceItemTemplate',
    'FinanceCategory',
    'FinanceItem',
    'MatterSubTypeEventTemplate',
    'CaseEvent',
    'InvoiceSeq',
    'BillingSettings',
    'BillingLineTemplate',
    'CaseInvoice',
    'CaseInvoiceLine',
    'DocusignDocumentTier',
    'DocusignSignatureLevel',
    'DocusignSigningStatus',
    'DocusignRecipientStatus',
    'DocusignIntegrationSettings',
    'DocusignSigningRequest',
    'DocusignSigningRecipient',
    'CanarySignStatus',
    'CanarySignRecipientStatus',
    'CanarySignOrderMode',
    'CanarySignFieldType',
    'CanarySignAuditEventType',
    'CanarySignRequest',
    'CanarySignRecipient',
    'CanarySignField',
    'CanarySignAuditEvent',
    'CaseraIntegrationSettings',
    'CaseraCaseLink',
    'CaseraOrder',
    'CaseraOrderProduct',
    'CaseraWebhookEvent',
    'HmlrIntegrationSettings',
    'HmlrCaseLink',
    'HmlrOrder',
    'CommercialFundsSettings',
    'SearchIntegrationSettings',
]

from app.models.upload_receipts import UploadReceipt

from app.models.document_recovery import DocumentRecovery
from app.models.ledger_operation import LedgerOperation
from app.models.invoice_allocation_reversal import InvoiceAllocationReversal
from app.models.financial_report_snapshot import FinancialReportSnapshot
from app.models.document_operation import DocumentOperation
from app.models.notification_outbox import NotificationOutbox, NotificationAttempt
from app.models.staff_notifications import CaseNotificationAudience, StaffAppNotification
from app.models.canary_sign_recovery import CanarySignRecovery

from .portal_contact import PortalMatterBlock

from app.models.commercial_connection import CommercialConnection, CommercialCredential, CommercialOperation, CommercialApplication

from app.models.bank import BankOpeningBalance

from app.models.bank_evidence import BankStatementEvidence

from app.models.invoice_document import AccountInvoiceDocument
from app.models.account_document import AccountReconciliationDocument, register_guards
register_guards()
