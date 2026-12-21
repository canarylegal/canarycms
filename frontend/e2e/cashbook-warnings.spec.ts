import {expect,test} from '@playwright/test'
import {credentials,caseId} from './core-helpers'
import {verifyEmptyTestBank} from './reconciliation-helpers'

test('direct Exceptions access, audited dismissal, reload persistence and unchanged accounting controls',async({page})=>{
 const user=credentials('APPROVER');await page.goto('/')
 await page.getByLabel('Email address',{exact:true}).fill(user.email);await page.getByLabel('Password',{exact:true}).fill(user.password)
 await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible()
 const created=await page.request.post('/api/admin/bank-accounts',{data:{name:`Provisional warning ${Date.now()}`,account_kind:'client'}});expect(created.status()).toBe(200);const bank=await created.json()
 const accounts=()=>page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Accounts',exact:true}).click()
 await accounts();await page.getByRole('tab',{name:/^Exceptions(?: \(\d+\))?$/}).click()
 const checks=page.getByRole('region',{name:'Cashbook integrity checks',exact:true}),warning=checks.getByRole('region',{name:`${bank.name} cashbook warning`,exact:true})
 await expect(warning).toContainText('No verified opening balance is available')
 const before=(await(await page.request.get(`/api/accounts/banking/cashbook?bank_id=${bank.id}`)).json()).banks[0]
 await warning.getByRole('button',{name:'Dismiss warning',exact:true}).click()
 await expect(warning.getByRole('button',{name:'Confirm dismissal',exact:true})).toBeDisabled()
 await warning.getByRole('textbox',{name:'Reason for dismissal',exact:true}).fill('Opening statement requested; acknowledged for synthetic migration review')
 for(const width of [1440,390]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await page.screenshot({path:test.info().outputPath(`cashbook-dismissal-${width}.png`),fullPage:true})}
 await page.setViewportSize({width:1280,height:900})
 await warning.getByRole('button',{name:'Cancel',exact:true}).click();await expect(warning.getByRole('button',{name:'Dismiss warning',exact:true})).toBeVisible()
 await warning.getByRole('button',{name:'Dismiss warning',exact:true}).click()
 await warning.getByRole('textbox',{name:'Reason for dismissal',exact:true}).fill('Opening statement requested; acknowledged for synthetic migration review')
 const saved=page.waitForResponse(r=>r.url().endsWith('/cashbook/dismiss-warning')&&r.request().method()==='POST')
 await warning.getByRole('button',{name:'Confirm dismissal',exact:true}).click();expect((await saved).status()).toBe(200)
 await expect(warning).toHaveCount(0)
 await checks.getByText(/Dismissed cashbook warnings \(/).click();await expect(checks).toContainText('Opening statement requested; acknowledged for synthetic migration review')
 const after=(await(await page.request.get(`/api/accounts/banking/cashbook?bank_id=${bank.id}`)).json()).banks[0]
 expect(after.warning_dismissed).toBe(true);expect(after.verified).toBe(false);expect(after.issues).toEqual(before.issues);expect(after.current_balance_pence).toBe(before.current_balance_pence)
 const audit=await page.request.get(`/api/admin/audit-events?accounts_only=true&entity_id=${bank.id}`);expect(audit.status()).toBe(200)
 const events=(await audit.json()).filter((x:{action:string})=>x.action==='accounts.cashbook_warning.dismiss')
 expect(events).toHaveLength(1);expect(events[0].actor_display_name).toBeTruthy();expect(events[0].meta.reason).toContain('Opening statement requested');expect(events[0].summary).toContain('Dismissed provisional cashbook warning')
 // Concurrent retry must not record duplicate dismissals.
 const retry={bank_id:bank.id,warning_key:before.warning_key,reason:'Retry acknowledgement'}
 const retries=await Promise.all([page.request.post('/api/accounts/banking/cashbook/dismiss-warning',{data:retry}),page.request.post('/api/accounts/banking/cashbook/dismiss-warning',{data:retry})]);for(const response of retries)expect(response.status()).toBe(200)
 expect((await(await page.request.get(`/api/admin/audit-events?action=accounts.cashbook_warning.dismiss&entity_id=${bank.id}`)).json())).toHaveLength(1)
 const matter=await caseId(page.request)
 const denied=await page.request.post(`/api/cases/${matter}/ledger/post`,{data:{description:'Must remain blocked',amount_pence:100,client_direction:'credit',contact_label:'N/A',firm_bank_account_id:bank.id,payment_method:'bacs'}});expect(denied.status()).toBe(409)
 await page.reload();await accounts();await page.getByRole('tab',{name:/^Exceptions(?: \(\d+\))?$/}).click();await expect(checks.getByText(/Dismissed cashbook warnings \(/)).toBeVisible();await expect(warning).toHaveCount(0)
 await page.getByRole('tab',{name:'Client cashbook',exact:true}).click();await page.getByRole('combobox',{name:'Client bank',exact:true}).selectOption(bank.id)
 await expect(page.getByRole('region',{name:`Cashbook for ${bank.name}`,exact:true})).toContainText('£0.00')
 await expect(page.getByText('Cashbook balance is provisional.',{exact:true})).toHaveCount(0)
 // Real verification resolves the finding and invalidates an old dismissal key.
 await verifyEmptyTestBank(page,bank.id)
 expect((await page.request.post('/api/accounts/banking/cashbook/dismiss-warning',{data:retry})).status()).toBe(409)
 await page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Admin Settings',exact:true}).click()
 await page.getByRole('tab',{name:'Audit',exact:true}).click()
 await page.getByLabel('Action',{exact:true}).fill('accounts.cashbook_warning.dismiss')
 await page.getByRole('button',{name:'Apply',exact:true}).click()
 await expect(page.getByText(events[0].summary,{exact:true})).toBeVisible()
})
