import {verifyEmptyTestBank} from './reconciliation-helpers'
import {selectReconciliationBank} from './reconciliation-helpers'
import { expect, test } from '@playwright/test'
import { credentials, caseId } from './core-helpers'

test('bank matching recovers a lost response and audited corrections preserve reconciliation', async ({ page }) => {
  await page.goto('/')
  const user = credentials('APPROVER')
  await page.getByLabel('Email address', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  const id = await caseId(page.request)
  const bankResponse = await page.request.post('/api/admin/bank-accounts', { data: { name: `CI bank ${Date.now()}`, account_kind: 'client' } })
  expect(bankResponse.status()).toBe(200)
  const bank = await bankResponse.json()

  await verifyEmptyTestBank(page,bank.id)
const description = `Bank recovery receipt ${Date.now()}`
  expect((await page.request.post(`/api/cases/${id}/ledger/post`, { data: {
    description, amount_pence: 10000, client_direction: 'credit', contact_label: 'N/A',
    firm_bank_account_id: bank.id, payment_method: 'bacs',
  } })).status()).toBe(204)
  const ledger = await (await page.request.get(`/api/cases/${id}/ledger`)).json()
  const pair = ledger.entries.find((e: { description: string }) => e.description === description).pair_id
  const today = new Date().toISOString().slice(0, 10)
  // Existing imported statements enter the same workflow as new uploads.
  const importedResponse=await page.request.post('/api/accounts/banking/statements/import',{multipart:{firm_bank_account_id:bank.id,file:{name:'statement.csv',mimeType:'text/csv',buffer:Buffer.from(`Date,Description,Amount\n${today},${description},100.00\n`)}}})
  expect(importedResponse.status()).toBe(200)
  const imported=await importedResponse.json(), line=imported.lines[0]
  const endpoint = `/api/accounts/banking/statements/lines/${line.id}`
  await page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Accounts',exact:true}).click()
  await page.getByRole('tab',{name:'Reconciliations',exact:true}).click()
  await page.getByRole('button',{name:'New reconciliation',exact:true}).click()
  const section=page.getByRole('region',{name:'Three-way reconciliation'})
  await selectReconciliationBank(page,bank)
  await section.getByRole('combobox',{name:`Select an imported statement for ${bank.name}`,exact:true}).selectOption(imported.id)
  await section.getByRole('button',{name:'Continue to matching',exact:true}).click()
  const matching=section.getByRole('region',{name:'Match statement transactions',exact:true})
  const statementRow=matching.getByRole('row').filter({hasText:description})
  await statementRow.getByRole('button',{name:/^(Unmatched|Suggested match):/}).click()
  await matching.getByRole('radio',{name:new RegExp(`Select .*${description}`)}).check()
  let lostResponse = false
  await page.route(new RegExp(`/(?:statements/lines/${line.id}/match|reports/three-way/matching/confirm-accounts)$`), async route => {
    if (!lostResponse) {
      lostResponse = true
      expect((await route.fetch()).status()).toBe(200)
      await route.abort('failed')
    } else await route.continue()
  })
  await matching.getByRole('button',{name:'Confirm selected match',exact:true}).click()
  // Reload-on-error observes the committed result without repeating the write.
  const matchedRow = page.getByRole('row').filter({ hasText: description }).filter({ has: page.getByRole('button', { name: /^Matched:/ }) })
  await expect(matchedRow).toContainText('Matched')
  expect(lostResponse).toBe(true)
  expect((await page.request.post(`${endpoint}/unmatch`, { data: { expected_version: 0 } })).status()).toBe(409)
  await matchedRow.getByRole('button', { name: /^Matched:/ }).click()
  await matching.getByRole('button',{name:'Cancel match',exact:true}).click()
  await expect(matching.getByRole('row').filter({hasText:description}).getByRole('button',{name:/^(Unmatched|Suggested match):/})).toBeVisible()
  const history = await (await page.request.get(`${endpoint}/history`)).json()
  expect(history.filter((e: { action: string }) => e.action === 'bank.statement.match')).toHaveLength(1)
  const correction = history.find((e: { action: string }) => e.action === 'bank.statement.unmatch')
  const restored = await page.request.post(`${endpoint}/restore`, { data: { expected_version: 2, event_id: correction.id, reason: 'Undo verification correction' } })
  expect(restored.status()).toBe(200)
  expect((await restored.json()).matched_pair_id).toBe(pair)
  const created = await page.request.post('/api/accounts/banking/reconciliations', { data: {
    firm_bank_account_id: bank.id, period_end_date: today, statement_balance_pence: 10000,
  } })
  expect(created.status()).toBe(200)
  const recon = await created.json()
  expect(recon.difference_pence).toBe(0)
  const reconEndpoint = `/api/accounts/banking/reconciliations/${recon.id}`
  expect((await page.request.post(`${reconEndpoint}/approve`, { data: { expected_version: 0 } })).status()).toBe(200)
  // Both historical formats remain reachable through the same report list.
  const originalBytes=await (await page.request.get(`/api/reports/three-way/${recon.id}/report`)).body()
  await section.getByRole('button',{name:'Back',exact:true}).click()
  const register=page.getByRole('region',{name:'Stored reconciliation reports',exact:true})
  await register.getByLabel('Search reports',{exact:true}).fill(bank.name)
  page.once('dialog',dialog=>dialog.accept())
  await register.getByRole('button',{name:'View report',exact:true}).click()
  const stored=page.getByRole('region',{name:'Stored reconciliation',exact:true})
  await expect(stored.getByText('This report retains its original format. It is not an approved three-way reconciliation.',{exact:true})).toBeVisible()
  const download=page.waitForEvent('download');await stored.getByRole('button',{name:'Download original report',exact:true}).click()
  const file=await download;expect(file.suggestedFilename()).toMatch(/\.zip$/)
  const {readFile}=await import('node:fs/promises');expect(await readFile((await file.path())!)).toEqual(originalBytes)
  const firm=await page.request.post('/api/reports/reconciliations',{data:{period_end_date:'2000-01-31',bank_statement_balance_pence:0,notes:'Original firm format browser fixture'}})
  expect(firm.status()).toBe(201)
  await stored.getByRole('button',{name:'Back to reports',exact:true}).click()
  await register.getByRole('combobox',{name:'Bank or scope',exact:true}).selectOption('firm')
  await register.getByRole('row').filter({has:page.getByRole('cell',{name:'31/01/2000',exact:true})}).getByRole('button',{name:'View report',exact:true}).click()
  await expect(stored.getByText('Original firm format browser fixture',{exact:true})).toBeVisible()
  await expect(stored.getByText(/This draft uses the previous reporting format/)).toBeVisible()
  const originalDownload=page.waitForEvent('download');await stored.getByRole('button',{name:'Download original report',exact:true}).click()
  expect((await originalDownload).suggestedFilename()).toMatch(/\.docx$/)
  expect((await page.request.post(`${endpoint}/unmatch`, { data: { expected_version: 3 } })).status()).toBe(409)
  expect((await page.request.post(`${reconEndpoint}/reopen`, { data: { expected_version: 1, reason: 'Correction drill' } })).status()).toBe(200)
  expect((await page.request.post(`${endpoint}/unmatch`, { data: { expected_version: 3 } })).status()).toBe(200)
  // Deactivate this isolated fixture bank so subsequent fixtures keep their original posting defaults.
  expect((await page.request.patch(`/api/admin/bank-accounts/${bank.id}`, { data: { is_active: false } })).status()).toBe(200)
})
