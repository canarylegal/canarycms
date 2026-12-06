import type { RefObject } from 'react'
import type {
  CaseContactOut,
  CaseEventsOut,
  CasePropertyDetailsOut,
  CasePropertyPayload,
  FinanceOut,
  LedgerOut,
  TaskMenuRow,
} from '../types'
import {
  CommercialMatterLandRegistryRailSlot,
  CommercialMatterSdltRailSlot,
  CommercialMatterSearchesRailSlot,
} from '../commercial/CommercialSlotHosts'
import { CaseLeftMenuIcon } from './caseDetailChrome'
import { ledgerSignedGb } from './caseDetailHelpers'
import { financeBalanceLabel, financeCaseTotals, penceGb } from './financeTotals'
import { matterContactTypeLabel } from './matterLabels'
import { propertyTenureLabel } from './propertyLabels'

export type CaseDetailLeftDocPanel =
  | 'overview'
  | 'documents'
  | 'events'
  | 'finance'
  | 'property'
  | 'searches'
  | 'land-registry'
  | 'sdlt'
  | 'tasks'
  | 'contacts'
  | 'edit-details'
  | 'notifications'
  | 'accounts'
  | 'portal-share'
  | 'portal-hub'
  | 'firm-module'

export type CaseDetailLeftOpen = {
  contacts: boolean
  accounts: boolean
  tasks: boolean
  property: boolean
  searches: boolean
  landRegistry: boolean
  sdlt: boolean
  events: boolean
  finance: boolean
  portal: boolean
}

export type CaseDetailLeftAccordionKey = keyof CaseDetailLeftOpen

type Props = {
  busy: boolean
  caseDocPanel: CaseDetailLeftDocPanel
  leftOpen: CaseDetailLeftOpen
  toggleLeftAccordion: (key: CaseDetailLeftAccordionKey) => void
  goToOverview: () => void
  setCaseDocPanel: (panel: CaseDetailLeftDocPanel) => void
  caseContacts: CaseContactOut[]
  caseContactsMenuOrder: CaseContactOut[]
  matterTypeOptions: { value: string; label: string }[]
  contactRowMenu: null | { cc: CaseContactOut; x: number; y: number }
  setContactRowMenu: (v: null | { cc: CaseContactOut; x: number; y: number }) => void
  contactRowMenuRef: RefObject<HTMLDivElement | null>
  setContactAddOpen: (v: boolean) => void
  setEditSnapshot: (cc: CaseContactOut | null) => void
  setPushToGlobal: (v: boolean) => void
  setMatterContactType: (v: string) => void
  setMatterContactReference: (v: string) => void
  setLawyerLinkClientIds: (v: string[]) => void
  setContactAddErr: (v: string | null) => void
  setSelectedGlobalContactId: (v: string | null) => void
  accountsPreview: LedgerOut | null
  accountsPreviewErr: string | null
  hasTasksMenu: boolean
  sidebarTaskRows: TaskMenuRow[]
  hasPropertyMenu: boolean
  propertyLoading: boolean
  propertyDetails: CasePropertyDetailsOut | null
  setPropertyDraft: (d: CasePropertyPayload) => void
  setPropertyBaseline: (d: CasePropertyPayload) => void
  hasSearchesMenu: boolean
  hasLandRegistryMenu: boolean
  hasSdltMenu: boolean
  /** Staff JWT for commercial rail slots (Searches, Land Registry, SDLT). */
  token: string
  caseId: string
  hasEventsMenu: boolean
  eventsPreview: CaseEventsOut | null
  hasFinanceMenu: boolean
  financePreview: FinanceOut | null
  /** Phase 4 firm module panel slot (when a firm package module is attached). */
  firmModuleNavLabel?: string | null
  portalEnabled: boolean
  portalPreview: { outstanding: number; completed: number } | null
  portalPreviewErr: string | null
}

export function CaseDetailLeftNav({
  busy,
  caseDocPanel,
  leftOpen,
  toggleLeftAccordion,
  goToOverview,
  setCaseDocPanel,
  caseContacts,
  caseContactsMenuOrder,
  matterTypeOptions,
  contactRowMenu,
  setContactRowMenu,
  contactRowMenuRef,
  setContactAddOpen,
  setEditSnapshot,
  setPushToGlobal,
  setMatterContactType,
  setMatterContactReference,
  setLawyerLinkClientIds,
  setContactAddErr,
  setSelectedGlobalContactId,
  accountsPreview,
  accountsPreviewErr,
  hasTasksMenu,
  sidebarTaskRows,
  hasPropertyMenu,
  propertyLoading,
  propertyDetails,
  setPropertyDraft,
  setPropertyBaseline,
  hasSearchesMenu,
  hasLandRegistryMenu,
  hasSdltMenu,
  token,
  caseId,
  hasEventsMenu,
  eventsPreview,
  hasFinanceMenu,
  financePreview,
  firmModuleNavLabel,
  portalEnabled,
  portalPreview,
  portalPreviewErr,
}: Props) {
  return (
    <>
      <div className="card caseMatterSections">
        <button
          type="button"
          className={`accHead caseLeftNavItem${caseDocPanel === 'documents' || caseDocPanel === 'overview' ? ' is-active' : ''}`}
          aria-current={caseDocPanel === 'documents' || caseDocPanel === 'overview' ? 'page' : undefined}
          onClick={goToOverview}
        >
          <CaseLeftMenuIcon name="overview" />
          <span>Overview</span>
        </button>
        {firmModuleNavLabel ? (
          <button
            type="button"
            className={`accHead caseLeftNavItem${caseDocPanel === 'firm-module' ? ' is-active' : ''}`}
            aria-current={caseDocPanel === 'firm-module' ? 'page' : undefined}
            onClick={() => setCaseDocPanel('firm-module')}
          >
            <CaseLeftMenuIcon name="tasks" />
            <span>{firmModuleNavLabel}</span>
          </button>
        ) : null}
        <div className="accordion">
          <button
            className={`accHead${caseDocPanel === 'contacts' ? ' is-active' : ''}`}
            aria-expanded={leftOpen.contacts}
            aria-current={caseDocPanel === 'contacts' ? 'page' : undefined}
            onClick={() => toggleLeftAccordion('contacts')}
          >
            <CaseLeftMenuIcon name="contacts" />
            <span>Contacts</span>
            <span className="muted">{leftOpen.contacts ? '▾' : '▸'}</span>
          </button>
          {leftOpen.contacts ? (
            <div className="accBody">
              <>
                <div className="list caseLeftContactsList">
                  {caseContactsMenuOrder.map((cc) => (
                    <div
                      key={cc.id}
                      className="listCard caseLeftContactCard"
                      onDoubleClick={() => {
                        if (busy) return
                        setContactAddOpen(false)
                        setEditSnapshot(cc)
                        setPushToGlobal(false)
                        setCaseDocPanel('contacts')
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        setContactRowMenu({ cc, x: e.clientX, y: e.clientY })
                      }}
                    >
                      <div className="caseLeftContactMeta">
                        <div className="listTitle">{cc.name}</div>
                        <div className="muted">
                          {matterContactTypeLabel(cc.matter_contact_type, matterTypeOptions)}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn caseLeftCompactBtn"
                        disabled={busy}
                        onClick={() => {
                          setContactAddOpen(false)
                          setEditSnapshot(cc)
                          setPushToGlobal(false)
                          setCaseDocPanel('contacts')
                        }}
                      >
                        Edit
                      </button>
                    </div>
                  ))}
                  {caseContacts.length === 0 ? <div className="muted">No contacts yet.</div> : null}
                </div>
                {contactRowMenu ? (
                  <div
                    ref={contactRowMenuRef}
                    className="docContextMenu"
                    style={{
                      position: 'fixed',
                      left: contactRowMenu.x,
                      top: contactRowMenu.y,
                      zIndex: 40,
                    }}
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <div
                      className="docContextItem"
                      role="menuitem"
                      tabIndex={0}
                      onClick={() => {
                        const cc = contactRowMenu.cc
                        setContactRowMenu(null)
                        setContactAddOpen(false)
                        setEditSnapshot(cc)
                        setPushToGlobal(false)
                        setCaseDocPanel('contacts')
                      }}
                    >
                      Open
                    </div>
                  </div>
                ) : null}
                <button
                  type="button"
                  className="btn caseLeftCompactBtn"
                  disabled={busy}
                  onClick={() => {
                    setEditSnapshot(null)
                    setMatterContactType('')
                    setMatterContactReference('')
                    setLawyerLinkClientIds([])
                    setContactAddErr(null)
                    setSelectedGlobalContactId(null)
                    setContactAddOpen(true)
                    setCaseDocPanel('contacts')
                  }}
                >
                  Add contact…
                </button>
              </>
            </div>
          ) : null}
        </div>
      </div>

      <div className="card">
        <div className="accordion">
          <button
            className={`accHead${caseDocPanel === 'accounts' ? ' is-active' : ''}`}
            aria-expanded={leftOpen.accounts}
            aria-current={caseDocPanel === 'accounts' ? 'page' : undefined}
            onClick={() => toggleLeftAccordion('accounts')}
          >
            <CaseLeftMenuIcon name="accounts" />
            <span>Accounts</span>
            <span className="muted">{leftOpen.accounts ? '▾' : '▸'}</span>
          </button>
          {leftOpen.accounts ? (
            <div className="accBody">
              {accountsPreviewErr ? (
                <div className="muted">{accountsPreviewErr}</div>
              ) : accountsPreview ? (
                <div className="stack caseLeftRailPreview">
                  <div>
                    Client balance:{' '}
                    <strong>{ledgerSignedGb(accountsPreview.client.balance_pence)}</strong>
                  </div>
                  <div>
                    Office balance:{' '}
                    <strong>{ledgerSignedGb(accountsPreview.office.balance_pence)}</strong>
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    Ledger and time recording
                  </div>
                </div>
              ) : (
                <div className="muted">Loading…</div>
              )}
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => setCaseDocPanel('accounts')}
              >
                Open accounts
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {hasTasksMenu ? (
        <div className="card">
          <div className="accordion">
            <button
              className={`accHead${caseDocPanel === 'tasks' ? ' is-active' : ''}`}
              aria-expanded={leftOpen.tasks}
              aria-current={caseDocPanel === 'tasks' ? 'page' : undefined}
              onClick={() => toggleLeftAccordion('tasks')}
            >
              <CaseLeftMenuIcon name="tasks" />
              <span>Tasks</span>
              <span className="muted">{leftOpen.tasks ? '▾' : '▸'}</span>
            </button>
            {leftOpen.tasks ? (
              <div className="accBody">
                <div className="caseLeftRailPreview">
                  {(() => {
                    if (sidebarTaskRows.length === 0) return 'No tasks yet.'
                    const outstanding = sidebarTaskRows.filter((t) => t.status !== 'done').length
                    const completed = sidebarTaskRows.length - outstanding
                    if (outstanding === 0) return `${completed} completed`
                    if (completed === 0) return `${outstanding} outstanding`
                    return `${outstanding} outstanding · ${completed} completed`
                  })()}
                </div>
                <button type="button" className="btn" disabled={busy} onClick={() => setCaseDocPanel('tasks')}>
                  Open tasks
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {hasPropertyMenu ? (
        <div className="card">
          <div className="accordion">
            <button
              className={`accHead${caseDocPanel === 'property' ? ' is-active' : ''}`}
              aria-expanded={leftOpen.property}
              aria-current={caseDocPanel === 'property' ? 'page' : undefined}
              onClick={() => toggleLeftAccordion('property')}
            >
              <CaseLeftMenuIcon name="property" />
              <span>Property</span>
              <span className="muted">{leftOpen.property ? '▾' : '▸'}</span>
            </button>
            {leftOpen.property ? (
              <div className="accBody">
                {propertyLoading ? (
                  <div className="muted">Loading…</div>
                ) : !propertyDetails?.has_details ? (
                  <>
                    <div className="muted">No details added</div>
                    <button
                      type="button"
                      className="btn"
                      style={{ marginTop: 8 }}
                      disabled={busy}
                      onClick={() => {
                        const blank: CasePropertyPayload = {
                          is_non_postal: false,
                          uk: {},
                          free_lines: ['', '', '', '', '', ''],
                          title_numbers: [],
                          tenure: null,
                        }
                        setPropertyDraft(blank)
                        setPropertyBaseline(JSON.parse(JSON.stringify(blank)) as CasePropertyPayload)
                        setCaseDocPanel('property')
                      }}
                    >
                      Add
                    </button>
                  </>
                ) : (
                  <>
                    <div className="stack" style={{ gap: 4 }}>
                      {propertyDetails.payload.title_numbers
                        .map((t) => t.trim())
                        .filter(Boolean)
                        .map((t, i) => (
                          <div key={`title-${i}`}>Title number: {t}</div>
                        ))}
                      {propertyTenureLabel(propertyDetails.payload.tenure ?? undefined) ? (
                        <div>{propertyTenureLabel(propertyDetails.payload.tenure ?? undefined)}</div>
                      ) : null}
                      {propertyDetails.payload.existing_lender_case_contact_id ? (
                        <div>
                          Existing lender:{' '}
                          {caseContacts.find((c) => c.id === propertyDetails.payload.existing_lender_case_contact_id)
                            ?.name ?? '-'}
                        </div>
                      ) : null}
                      {propertyDetails.payload.charge_date ? (
                        <div>
                          Charge date:{' '}
                          {(() => {
                            const raw = propertyDetails.payload.charge_date ?? ''
                            const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
                            return m ? `${m[3]}/${m[2]}/${m[1]}` : raw
                          })()}
                        </div>
                      ) : null}
                      {(propertyDetails.payload.is_non_postal
                        ? propertyDetails.payload.free_lines
                        : [
                            propertyDetails.payload.uk.line1,
                            propertyDetails.payload.uk.line2,
                            propertyDetails.payload.uk.town,
                            propertyDetails.payload.uk.county,
                            propertyDetails.payload.uk.postcode,
                            propertyDetails.payload.uk.country,
                          ]
                      )
                        .map((ln) => (ln || '').trim())
                        .filter(Boolean)
                        .map((ln, i) => (
                          <div key={`prop-line-${i}`}>{ln}</div>
                        ))}
                    </div>
                    <button
                      type="button"
                      className="btn"
                      style={{ marginTop: 8 }}
                      disabled={busy}
                      onClick={() => {
                        const d: CasePropertyPayload = {
                          ...propertyDetails.payload,
                          free_lines: [...propertyDetails.payload.free_lines],
                          title_numbers: [...propertyDetails.payload.title_numbers],
                          tenure: propertyDetails.payload.tenure ?? null,
                        }
                        setPropertyDraft(d)
                        setPropertyBaseline(JSON.parse(JSON.stringify(d)) as CasePropertyPayload)
                        setCaseDocPanel('property')
                      }}
                    >
                      Edit
                    </button>
                  </>
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {hasSearchesMenu ? (
        <div className="card">
          <div className="accordion">
            <button
              className={`accHead${caseDocPanel === 'searches' ? ' is-active' : ''}`}
              aria-expanded={leftOpen.searches}
              aria-current={caseDocPanel === 'searches' ? 'page' : undefined}
              onClick={() => toggleLeftAccordion('searches')}
            >
              <CaseLeftMenuIcon name="searches" />
              <span>Searches</span>
              <span className="muted">{leftOpen.searches ? '▾' : '▸'}</span>
            </button>
            {leftOpen.searches ? (
              <div className="accBody">
                <CommercialMatterSearchesRailSlot
                  caseId={caseId}
                  token={token}
                  busy={busy}
                  onOpenPanel={() => setCaseDocPanel('searches')}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {hasLandRegistryMenu ? (
        <div className="card">
          <div className="accordion">
            <button
              className={`accHead${caseDocPanel === 'land-registry' ? ' is-active' : ''}`}
              aria-expanded={leftOpen.landRegistry}
              aria-current={caseDocPanel === 'land-registry' ? 'page' : undefined}
              onClick={() => toggleLeftAccordion('landRegistry')}
            >
              <CaseLeftMenuIcon name="land-registry" />
              <span>Land Registry</span>
              <span className="muted">{leftOpen.landRegistry ? '▾' : '▸'}</span>
            </button>
            {leftOpen.landRegistry ? (
              <div className="accBody">
                <CommercialMatterLandRegistryRailSlot
                  caseId={caseId}
                  token={token}
                  busy={busy}
                  onOpenPanel={() => setCaseDocPanel('land-registry')}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {hasSdltMenu ? (
        <div className="card">
          <div className="accordion">
            <button
              className={`accHead${caseDocPanel === 'sdlt' ? ' is-active' : ''}`}
              aria-expanded={leftOpen.sdlt}
              aria-current={caseDocPanel === 'sdlt' ? 'page' : undefined}
              onClick={() => toggleLeftAccordion('sdlt')}
            >
              <CaseLeftMenuIcon name="sdlt" />
              <span>SDLT</span>
              <span className="muted">{leftOpen.sdlt ? '▾' : '▸'}</span>
            </button>
            {leftOpen.sdlt ? (
              <div className="accBody">
                <CommercialMatterSdltRailSlot
                  caseId={caseId}
                  token={token}
                  busy={busy}
                  onOpenPanel={() => setCaseDocPanel('sdlt')}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {hasEventsMenu ? (
        <div className="card">
          <div className="accordion">
            <button
              className={`accHead${caseDocPanel === 'events' ? ' is-active' : ''}`}
              aria-expanded={leftOpen.events}
              aria-current={caseDocPanel === 'events' ? 'page' : undefined}
              onClick={() => toggleLeftAccordion('events')}
            >
              <CaseLeftMenuIcon name="events" />
              <span>Calendar</span>
              <span className="muted">{leftOpen.events ? '▾' : '▸'}</span>
            </button>
            {leftOpen.events ? (
              <div className="accBody">
                {eventsPreview ? (
                  <div className="stack" style={{ gap: 6 }}>
                    {eventsPreview.events.length === 0 ? (
                      <div className="muted">No event lines yet.</div>
                    ) : (
                      eventsPreview.events.slice(0, 6).map((ev) => (
                        <div key={ev.id} className="muted" style={{ fontSize: 13 }}>
                          {ev.track_in_calendar ? (
                            <span title="Synced to external calendar" aria-hidden style={{ marginRight: 4 }}>
                              🔔
                            </span>
                          ) : null}
                          <strong>{ev.name}</strong>
                          {ev.event_date
                            ? ` · ${new Date(ev.event_date).toLocaleDateString('en-GB')}`
                            : ' · No date'}
                        </div>
                      ))
                    )}
                    {eventsPreview.events.length > 6 ? (
                      <div className="muted" style={{ fontSize: 12 }}>
                        +{eventsPreview.events.length - 6} more…
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="muted">Loading…</div>
                )}
                <button type="button" className="btn" disabled={busy} onClick={() => setCaseDocPanel('events')}>
                  Open calendar
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {hasFinanceMenu ? (
        <div className="card">
          <div className="accordion">
            <button
              className={`accHead${caseDocPanel === 'finance' ? ' is-active' : ''}`}
              aria-expanded={leftOpen.finance}
              aria-current={caseDocPanel === 'finance' ? 'page' : undefined}
              onClick={() => toggleLeftAccordion('finance')}
            >
              <CaseLeftMenuIcon name="finance" />
              <span>Finances</span>
              <span className="muted">{leftOpen.finance ? '▾' : '▸'}</span>
            </button>
            {leftOpen.finance ? (
              <div className="accBody">
                {financePreview ? (
                  (() => {
                    const { dr, cr } = financeCaseTotals(financePreview, { includeVat: true })
                    const net = cr - dr
                    const creditBal = net >= 0
                    return (
                      <div className="stack caseLeftRailPreview">
                        <div>
                          Credits (inc VAT): <strong>{penceGb(cr)}</strong>
                        </div>
                        <div>
                          Debits (inc VAT): <strong>{penceGb(dr)}</strong>
                        </div>
                        <div
                          className={
                            creditBal
                              ? 'caseFinanceBalance caseFinanceBalance--ok'
                              : 'caseFinanceBalance caseFinanceBalance--dr'
                          }
                        >
                          {financeBalanceLabel(net)}:{' '}
                          <strong>
                            {net === 0
                              ? penceGb(0)
                              : creditBal
                                ? `${penceGb(net)} CR`
                                : `${penceGb(-net)} DR`}
                          </strong>
                        </div>
                      </div>
                    )
                  })()
                ) : (
                  <div className="muted">Loading…</div>
                )}
                <button type="button" className="btn" disabled={busy} onClick={() => setCaseDocPanel('finance')}>
                  Open finances
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {portalEnabled ? (
        <div className="card">
          <div className="accordion">
            <button
              className={`accHead${caseDocPanel === 'portal-hub' || caseDocPanel === 'portal-share' ? ' is-active' : ''}`}
              aria-expanded={leftOpen.portal}
              aria-current={caseDocPanel === 'portal-hub' || caseDocPanel === 'portal-share' ? 'page' : undefined}
              onClick={() => toggleLeftAccordion('portal')}
            >
              <CaseLeftMenuIcon name="portal" />
              <span>Portal</span>
              <span className="muted">{leftOpen.portal ? '▾' : '▸'}</span>
            </button>
            {leftOpen.portal ? (
              <div className="accBody">
                <div className="caseLeftRailPreview">
                  {portalPreviewErr
                    ? portalPreviewErr
                    : portalPreview
                      ? portalPreview.outstanding === 0 && portalPreview.completed === 0
                        ? 'Nothing sent yet.'
                        : portalPreview.outstanding === 0
                          ? `${portalPreview.completed} completed`
                          : portalPreview.completed === 0
                            ? `${portalPreview.outstanding} outstanding`
                            : `${portalPreview.outstanding} outstanding · ${portalPreview.completed} completed`
                      : 'Loading…'}
                </div>
                <button type="button" className="btn" disabled={busy} onClick={() => setCaseDocPanel('portal-hub')}>
                  Open portal
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}
