import {expect,test} from '@playwright/test'
// Suitable for authorised Lab copies: read-only navigation and report queries.
test('Accounts exposes cashbook, existing reconciliation records and accounting reports',async({page})=>{
 const email=process.env.E2E_APPROVER_EMAIL,password=process.env.E2E_APPROVER_PASSWORD
 if(!email||!password)throw new Error('Authorised test credentials required')
 await page.goto('/');await page.getByLabel('Email address',{exact:true}).fill(email);await page.getByLabel('Password',{exact:true}).fill(password);await page.getByRole('button',{name:'Sign in',exact:true}).click()
 await page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Accounts',exact:true}).click()
 await page.getByRole('tab',{name:'Client cashbook',exact:true}).click()
 await expect(page.getByRole('status')).toHaveCount(0)
 const response=await page.request.get('/api/accounts/banking/cashbook');expect(response.status()).toBe(200);const data=await response.json()
 const bank=data.banks.find((b:{entries:unknown[]})=>b.entries.length)||data.banks[0]
 if(bank){
  await page.getByRole('combobox',{name:'Client bank',exact:true}).selectOption(bank.bank_id)
  const book=page.getByRole('region',{name:`Cashbook for ${bank.bank_name}`,exact:true})
  const before=await book.locator('.cashbookBalances').innerText()
  await page.getByLabel('Search cashbook').fill('No such transaction __readonlycheck__')
  await expect(book.getByText('No cashbook entries match these filters.',{exact:true})).toBeVisible()
  expect(await book.locator('.cashbookBalances').innerText()).toBe(before)
  await page.getByLabel('Search cashbook').fill('')
 }
 await page.getByRole('tab',{name:'Reconciliations',exact:true}).click()
 const rows=await (await page.request.get('/api/reports/three-way/register')).json()
 await expect(page.getByLabel('Stored report count')).toContainText(`${rows.length} of ${rows.length} reports`)
 await page.getByRole('tab',{name:'Accounting reports',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Accounting reports',exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:/^Fee earners/})).toContainText(/All \([1-9]\d*\)/)
 const run=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/reports/client-office-balances')&&r.request().method()==='POST')
 await page.getByRole('button',{name:'Run report',exact:true}).click();expect((await run).status()).toBe(200)
 await expect(page.getByLabel('Report totals')).toBeVisible()
 await page.getByRole('button',{name:'Bank exports',exact:true}).click();await expect(page.getByText('End-of-month exports',{exact:true})).toBeVisible()
 await page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Reports',exact:true}).click();await page.locator('.reportsReportSelect .singleSelectDropdownTrigger').click()
 await expect(page.getByRole('option',{name:'Client & office balances',exact:true})).toHaveCount(0)
 await expect(page.getByRole('option',{name:'Client account reconcile',exact:true})).toHaveCount(0)
})
