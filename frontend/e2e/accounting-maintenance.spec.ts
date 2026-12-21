import {verifyEmptyTestBank} from './reconciliation-helpers'
import {selectReconciliationBank} from './reconciliation-helpers'
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { caseId, credentials } from './core-helpers'

for (const surface of ['matter', 'queue'] as const) {
test(`pending bank details, journal exclusion and import safeguards work from ${surface}`, async ({ page }) => {
  const user = credentials('APPROVER')
  await page.goto('/')
  await page.getByLabel('Email address', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  const id = await caseId(page.request)
  const destination = await caseId(page.request, '900002')
  const today = new Date().toISOString().slice(0, 10)
  const description = `Accounting maintenance ${Date.now()}`
  const bankResponse = await page.request.post('/api/admin/bank-accounts', { data: {
    name: description, account_kind: 'client', account_number: '12345678',
  } })
  expect(bankResponse.status()).toBe(200)
  const bank = await bankResponse.json()

  await verifyEmptyTestBank(page,bank.id)
try {
    expect((await page.request.post(`/api/cases/${id}/ledger/post`, { data: {
      description, amount_pence: 12345, client_direction: 'credit', contact_label: 'N/A',
      anticipated: true, anticipated_for_date: today, idempotency_key: randomUUID(),
    } })).status()).toBe(204)
    const entries = (await (await page.request.get(`/api/cases/${id}/ledger`)).json()).entries
    const pair = entries.find((e: { description: string }) => e.description === description).pair_id
    expect((await page.request.post(`/api/cases/${id}/ledger/approve/${pair}`)).status()).toBe(422)
    if (surface === 'matter') {
    await page.getByRole('button', { name: 'All matters', exact: true }).click()
    await page.getByRole('textbox', { name: 'Search cases', exact: true }).fill('900001')
    await page.getByRole('row', { name: /^900001\b/ }).dblclick()
    await page.locator('button.accHead').filter({ hasText: 'Accounts' }).click()
    await page.getByRole('button', { name: 'Open accounts', exact: true }).click()
    } else {
      await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Accounts', exact: true }).click()
      await page.getByRole('tab',{name:/^Work queue/}).click()
    }
    const row = page.getByRole('row').filter({ hasText: description })
    await row.getByRole('button', { name: 'Amend', exact: true }).click()
    const dialog = page.getByRole('dialog').filter({ hasText: 'Amend anticipated payment' })
    await dialog.getByRole('combobox', { name: 'Client bank account', exact: true }).selectOption(bank.id)
    await dialog.getByRole('combobox', { name: 'Payment method', exact: true }).selectOption('bacs')
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dialog).toBeHidden()
    const approval = page.waitForResponse(r => r.url().endsWith(`/ledger/approve/${pair}`))
    await row.getByRole('button', { name: 'Approve', exact: true }).click()
    expect((await approval).status()).toBe(204)
    const ledger = await (await page.request.get(`/api/cases/${id}/ledger`)).json()
    expect(ledger.entries.find((e: { pair_id: string }) => e.pair_id === pair)).toMatchObject({
      is_approved: true, is_anticipated: false, firm_bank_account_id: bank.id, payment_method: 'bacs',
    })
    const transfer = await page.request.post('/api/accounts/banking/journals', { data: {
      from_case_id: id, to_case_id: destination, firm_bank_account_id: bank.id,
      amount_pence: 345, description: `${description} internal`, idempotency_key: randomUUID(),
    } })
    expect(transfer.status(), await transfer.text()).toBe(200)
    const journal = await transfer.json()
    const outstanding = await (await page.request.get(`/api/accounts/banking/unpresented?firm_bank_account_id=${bank.id}`)).json()
    expect(outstanding.map((r: { pair_id: string }) => r.pair_id)).toEqual([pair])
    expect(outstanding[0].recognised_at).toBeTruthy()
    expect(outstanding.some((r: { pair_id: string }) => [journal.from_pair_id, journal.to_pair_id].includes(r.pair_id))).toBe(false)

    await page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Accounts',exact:true}).click()
    await page.getByRole('tab',{name:'Reconciliations',exact:true}).click()
  await page.getByRole('button',{name:'New reconciliation',exact:true}).click()
    const reconciliation=page.getByRole('region',{name:'Three-way reconciliation'})
    await selectReconciliationBank(page,bank)
    const csv = Buffer.from(`Date,Description,Amount\n${today},${description},123.45\n`)
    const imported=page.waitForResponse(r=>r.url().endsWith('/three-way/statement-evidence')&&r.request().method()==='POST')
    await reconciliation.getByLabel('Statement files',{exact:true}).setInputFiles({name:'maintenance.csv',mimeType:'text/csv',buffer:csv})
    await reconciliation.getByRole('button',{name:'Upload statements',exact:true}).click()
    const response=await imported;expect(response.status()).toBe(200)
    await expect(reconciliation.getByText(/CSV account identity and currency are not verified/).filter({visible:true})).toBeVisible()
    const evidence=(await response.json()).evidence
    const lines=await (await page.request.get(`/api/accounts/banking/statements/lines?firm_bank_account_id=${bank.id}&import_id=${evidence.import_id}`)).json()
    const line=lines[0]
    expect((await page.request.post('/api/accounts/banking/statements/import', { multipart: {
      firm_bank_account_id: bank.id, file: { name: 'renamed.csv', mimeType: 'text/csv', buffer: csv },
    } })).status()).toBe(409)
    for (const [currency, account] of [['USD','12345678'], ['GBP','87654321']]) {
      const buffer = Buffer.from(`<OFX><CURDEF>${currency}<ACCTID>${account}<BANKTRANLIST><STMTTRN><DTPOSTED>${today.replaceAll('-','')}<TRNAMT>123.45<FITID>1<NAME>Receipt</STMTTRN></BANKTRANLIST></OFX>`)
      expect((await page.request.post('/api/accounts/banking/statements/import', { multipart: {
        firm_bank_account_id: bank.id, file: { name: 'invalid.ofx', mimeType: 'application/x-ofx', buffer },
      } })).status()).toBe(400)
    }
    expect((await page.request.post(`/api/accounts/banking/statements/lines/${line.id}/match`, { data: {
      ledger_pair_id: pair, expected_version: 0,
    } })).status()).toBe(200)
    const rec = await page.request.post('/api/accounts/banking/reconciliations', { data: {
      firm_bank_account_id: bank.id, period_end_date: today, statement_balance_pence: 12345,
    } })
    expect(rec.status()).toBe(200)
    expect(await rec.json()).toMatchObject({ ledger_total_pence: 12345, unpresented_total_pence: 0,
      unmatched_statement_total_pence: 0, difference_pence: 0 })
    const pack = await page.request.post('/api/accounts/banking/eom', { data: {
      firm_bank_account_id: bank.id, period_end_date: today,
    } })
    expect(pack.status()).toBe(200)
    const download = await page.request.get(`/api/accounts/banking/eom/${(await pack.json()).id}/download`)
    expect(download.status()).toBe(200)
    const bytes = await download.body()
    expect(bytes.subarray(0,2).toString()).toBe('PK')
    await writeFile(test.info().outputPath('maintenance-eom.zip'), bytes)
  } finally {
    expect((await page.request.patch(`/api/admin/bank-accounts/${bank.id}`, { data: { is_active: false } })).status()).toBe(200)
  }
})

}
