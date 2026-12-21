import {openingStatement} from './reconciliation-helpers'
import {expect,test} from '@playwright/test'
import {credentials,caseId} from './core-helpers'
import {selectReconciliationBank} from './reconciliation-helpers'

test('cashier assigns multiple statements, confirms separate bank matches and approves both reports',async({page})=>{
 const user=credentials('APPROVER');await page.goto('/')
 await page.getByLabel('Email address',{exact:true}).fill(user.email);await page.getByLabel('Password',{exact:true}).fill(user.password)
 await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible()
 const id=await caseId(page.request),today=new Date().toISOString().slice(0,10),yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10),tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10)
 const banks=[]
 for(const letter of ['A','B']){
  const response=await page.request.post('/api/admin/bank-accounts',{data:{name:`Multi-bank ${letter} ${Date.now()}`,account_kind:'client'}});expect(response.status()).toBe(200);const bank=await response.json();banks.push(bank)
  expect((await page.request.post('/api/reports/three-way/openings',{data:{firm_bank_account_id:bank.id,as_of:yesterday,evidence_ids:await openingStatement(page,bank.id,yesterday),cashbook_balance_pence:0,statement_balance_pence:0,reference:'Verified new bank opening',reason:'Synthetic zero opening verification',outstanding:{}}})).status()).toBe(200)
  const originalResponse=await page.request.post('/api/reports/three-way/statement-evidence',{multipart:{bank_id:bank.id,reconciliation_date:yesterday,file:{name:'opening.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nSynthetic zero closing statement\n%%EOF')}}});expect(originalResponse.status()).toBe(200);const original=(await originalResponse.json()).evidence
  const priorResponse=await page.request.post('/api/reports/three-way',{data:{firm_bank_account_id:bank.id,period_end_date:yesterday,statement_balance_pence:0,reference:'Previous zero closing statement',evidence_ids:[original.id]}});expect(priorResponse.status()).toBe(200)
  const prior=await priorResponse.json();expect((await page.request.post(`/api/reports/three-way/${prior.id}/approve`,{data:{expected_version:prior.version}})).status()).toBe(200)
  expect((await page.request.post(`/api/cases/${id}/ledger/post`,{data:{description:`Bank ${letter} receipt`,amount_pence:40300,client_direction:'credit',contact_label:'N/A',firm_bank_account_id:bank.id,payment_method:'bacs',accounting_classification:'external'}})).status()).toBe(204)
 }
 await page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Accounts',exact:true}).click()
 await page.getByRole('tab',{name:'Reconciliations',exact:true}).click()
 await page.getByRole('button',{name:'New reconciliation',exact:true}).click()
 const flow=page.getByRole('region',{name:'Three-way reconciliation',exact:true})
 await flow.getByRole('checkbox',{name:'All active client banks',exact:true}).check()
 for(const bank of banks)await expect(flow.locator(`.reconciliationBankChoices input[value="${bank.id}"]`)).toBeChecked()
 await flow.getByRole('checkbox',{name:'All active client banks',exact:true}).uncheck()
 await selectReconciliationBank(page,banks[0]);await flow.locator(`.reconciliationBankChoices input[value="${banks[1].id}"]`).check()
 for(const n of [2,3,4])await expect(flow.getByRole('button',{name:new RegExp(`^${n}\\. `)})).toBeDisabled()
 await flow.getByLabel('Statement files',{exact:true}).setInputFiles([
  {name:'multi-a.csv',mimeType:'text/csv',buffer:Buffer.from(`Date,Description,Amount\n${today},Bank A receipt,403.00\n${tomorrow},Future bank entry,50.00\n`)},
  {name:'multi-b.csv',mimeType:'text/csv',buffer:Buffer.from(`Date,Description,Amount\n${today},Bank B receipt,403.00\n`)},
 ])
 await expect(flow.getByRole('button',{name:'Upload statements',exact:true})).toBeDisabled()
 await flow.getByRole('combobox',{name:'Account for multi-a.csv',exact:true}).selectOption(banks[0].id)
 await expect(flow.getByRole('button',{name:'Upload statements',exact:true})).toBeDisabled()
 await flow.getByRole('combobox',{name:'Account for multi-b.csv',exact:true}).selectOption(banks[1].id)
 const remove=await flow.getByRole('button',{name:'Remove multi-a.csv',exact:true}).boundingBox(),account=await flow.getByRole('combobox',{name:'Account for multi-a.csv',exact:true}).boundingBox()
 expect(Math.abs(remove!.y+remove!.height-account!.y-account!.height)).toBeLessThanOrEqual(2)
 await page.screenshot({path:test.info().outputPath('aligned-statement-files.png')})
 await flow.getByRole('button',{name:'Upload statements',exact:true}).click()
 await expect(flow.getByRole('button',{name:'Continue to matching',exact:true})).toBeEnabled()
 await flow.getByRole('checkbox',{name:'multi-b.csv',exact:true}).uncheck();await expect(flow.getByRole('button',{name:'2. Match',exact:true})).toBeDisabled()
 await flow.getByRole('checkbox',{name:'multi-b.csv',exact:true}).check()
 await expect(flow.getByRole('button',{name:/Download.*multi-/})).toHaveCount(0)
 const checkbox=await flow.getByRole('checkbox',{name:'multi-a.csv',exact:true}).boundingBox(),filename=await flow.getByText('multi-a.csv',{exact:true}).boundingBox()
 expect(checkbox!.x+checkbox!.width).toBeLessThan(filename!.x);expect(Math.abs(checkbox!.y+checkbox!.height/2-filename!.y-filename!.height/2)).toBeLessThan(18)
 await flow.getByRole('button',{name:'Continue to matching',exact:true}).click()
 const matching=flow.getByRole('region',{name:'Match statement transactions',exact:true})
 await expect(matching.getByLabel('Filtered transaction count')).toContainText('Showing 2 of 2')
 await expect(matching.getByRole('cell',{name:/^Future bank entry/})).toHaveCount(0)
 await expect(matching.getByText('multi-a.csv',{exact:true})).toHaveCount(0)
 await expect(matching.locator('.matchingBadge--exact')).toHaveCount(2)
 const nav=await flow.getByRole('navigation',{name:'Reconciliation steps',exact:true}).boundingBox(),filters=await matching.locator('fieldset.matchingFilters').boundingBox()
 expect(filters!.y-nav!.y-nav!.height).toBeLessThanOrEqual(25)
 await page.screenshot({path:test.info().outputPath('multi-bank-exact-suggestions.png')})
 await matching.getByRole('button',{name:'Confirm all exact matches (2)',exact:true}).click()
 await expect(matching.locator('.matchingBadge--matched')).toHaveCount(2)
 await expect(matching.getByLabel('Matching progress')).toContainText('2 of 2 matched')
 await matching.getByText('More filters',{exact:true}).click()
 await matching.getByRole('button',{name:'Show all dates',exact:true}).click();await expect(matching.getByRole('cell',{name:/^Future bank entry/})).toBeVisible()
 await matching.getByRole('button',{name:'Clear filters',exact:true}).click();await expect(matching.getByRole('cell',{name:/^Future bank entry/})).toHaveCount(0)
 await page.screenshot({path:test.info().outputPath('multi-bank-confirmed.png')})
 await flow.getByRole('button',{name:'3. Review',exact:true}).click()
 for(const bank of banks){
  await flow.getByRole('navigation',{name:'Bank reports',exact:true}).getByRole('button',{name:new RegExp(`^${bank.name}`)}).click()
  await flow.getByRole('button',{name:'3. Review',exact:true}).click()
  await expect(flow.getByRole('region',{name:'Reconciliation continuity',exact:true})).toContainText('Previous zero closing statement')
  await expect(flow.getByLabel('Verified statement closing balance (£)')).toHaveValue('')
  await flow.getByLabel('Verified statement closing balance (£)').fill('403')
  await flow.getByRole('button',{name:'Calculate three-way balances',exact:true}).click()
  await expect(flow.getByRole('row').filter({hasText:'Bank to cashbook difference'})).toContainText('0.00')
  await expect(flow.getByRole('row').filter({hasText:'Cashbook to ledger difference'})).toContainText('0.00')
  await flow.getByRole('button',{name:'Save three-way draft',exact:true}).click()
  await flow.getByRole('button',{name:'Finalise reconciliation',exact:true}).click()
  await expect(flow.getByRole('status')).toContainText('approved and archived')
 }
 const rows=await (await page.request.get('/api/reports/three-way/register')).json()
 for(const bank of banks){
  expect(rows.find((row:{bank_id:string})=>row.bank_id===bank.id).status).toBe('approved')
  expect((await page.request.patch(`/api/admin/bank-accounts/${bank.id}`,{data:{is_active:false}})).status()).toBe(200)
 }
})
