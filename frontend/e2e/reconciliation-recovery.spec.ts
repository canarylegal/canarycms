import {openingStatement} from './reconciliation-helpers'
import {expect,test,type Page} from '@playwright/test'
import {credentials,caseId} from './core-helpers'
const today=()=>new Date().toISOString().slice(0,10)
async function setup(page:Page,at=today()){
 const user=credentials('APPROVER');await page.goto('/')
 await page.getByLabel('Email address',{exact:true}).fill(user.email);await page.getByLabel('Password',{exact:true}).fill(user.password)
 await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible()
 await caseId(page.request) // Refuse to exercise financial mutations outside the synthetic fixture.
 const created=await page.request.post('/api/admin/bank-accounts',{data:{name:`Reconciliation recovery ${Date.now()}`,account_kind:'client'}});expect(created.status()).toBe(200);const bank=await created.json()
 const opening=await page.request.post('/api/reports/three-way/openings',{data:{firm_bank_account_id:bank.id,as_of:today(),evidence_ids:await openingStatement(page,bank.id,today()),cashbook_balance_pence:0,statement_balance_pence:0,reference:'Synthetic zero opening',reason:'Verified empty synthetic account',outstanding:{}}});expect(opening.status()).toBe(200)
 const retained=await page.request.post('/api/reports/three-way/statement-evidence',{multipart:{bank_id:bank.id,reconciliation_date:at,import_transactions:'false',file:{name:'synthetic-statement.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nSynthetic bank statement\n%%EOF')}}});expect(retained.status()).toBe(200)
 const evidence=(await retained.json()).evidence
 return {bank,evidence}
}
async function openDraft(page:Page,name:string){
 await page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Accounts',exact:true}).click()
 await page.getByRole('tab',{name:'Reconciliations',exact:true}).click()
 await page.getByLabel('Search reports',{exact:true}).fill(name);await page.getByRole('button',{name:'Continue',exact:true}).click()
 return page.getByRole('region',{name:'Three-way reconciliation',exact:true})
}
test('future cutoff is blocked in the browser and API without closing the current posting period',async({page})=>{
 const future=new Date(Date.now()+30*86400000).toISOString().slice(0,10),{bank,evidence}=await setup(page,future)
 const saved=await page.request.post('/api/reports/three-way',{data:{firm_bank_account_id:bank.id,period_end_date:future,statement_balance_pence:0,reference:'Future test cutoff',evidence_ids:[evidence.id]}});expect(saved.status()).toBe(200);const row=await saved.json()
 const f=await openDraft(page,bank.name);await f.getByRole('button',{name:'4. Finalise',exact:true}).click()
 await expect(f.getByLabel('Finalisation checks')).toContainText('A future reconciliation date cannot be finalised')
 await expect(f.getByRole('button',{name:'Finalise reconciliation',exact:true})).toBeDisabled()
 const approval=await page.request.post(`/api/reports/three-way/${row.id}/approve`,{data:{expected_version:row.version}});expect(approval.status()).toBe(409);expect((await approval.json()).detail).toContain('future reconciliation date')
 const current=await (await page.request.get(`/api/reports/three-way/${row.id}`)).json();expect(current.status).toBe('draft');expect(current.version).toBe(row.version)
 const id=await caseId(page.request),posting=await page.request.post(`/api/cases/${id}/ledger/post`,{data:{description:'Current receipt after rejected future approval',amount_pence:100,client_direction:'credit',contact_label:'N/A',firm_bank_account_id:bank.id,payment_method:'bacs',accounting_classification:'external'}});expect(posting.status()).toBe(204)
})
test('Save progress recovers a committed but lost response without a duplicate write',async({page})=>{
 const {bank,evidence}=await setup(page)
 const created=await page.request.post('/api/reports/three-way/preparations',{data:{firm_bank_account_id:bank.id,period_end_date:today(),balance:'0',reference:'Synthetic original',evidence_ids:[evidence.id]}});expect(created.status()).toBe(200);const draft=await created.json()
 const f=await openDraft(page,bank.name);await f.getByLabel('Discrepancy explanations and preparation notes').fill('Keep these inputs after interruption')
 let attempts=0
 await page.route('**/api/reports/three-way/preparations',async route=>{attempts++;const response=await route.fetch();expect(response.status()).toBe(200);await route.abort('failed')})
 await f.getByRole('button',{name:'Save progress',exact:true}).click()
 await expect(f.getByRole('status').filter({hasText:'saved draft was retrieved and its version and inputs verified'})).toBeVisible()
 expect(attempts).toBe(1)
 const saved=await (await page.request.get(`/api/reports/three-way/${draft.id}`)).json();expect(saved.version).toBe(draft.version+1);expect(saved.preparation.notes).toBe('Keep these inputs after interruption')
 await expect(f.getByLabel('Discrepancy explanations and preparation notes')).toHaveValue('Keep these inputs after interruption')
})
