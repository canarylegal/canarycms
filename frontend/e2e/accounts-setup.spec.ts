import {expect,test,type Page} from '@playwright/test'
import {credentials} from './core-helpers'
async function signIn(page:Page){const user=credentials('APPROVER');await page.goto('/');await page.getByLabel('Email address',{exact:true}).fill(user.email);await page.getByLabel('Password',{exact:true}).fill(user.password);await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible()}
const accounts=(page:Page)=>page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Accounts',exact:true})

test('bank management uses the available width and originals survive account deactivation',async({page})=>{
 await signIn(page)
 await accounts(page).click()
 await page.getByRole('tab',{name:'Bank accounts',exact:true}).click()
 const manager=page.getByRole('region',{name:'Bank accounts management',exact:true}),name=`Guided opening ${Date.now()}`
 await manager.getByLabel('Name',{exact:true}).fill(name)
 await manager.getByLabel('Default',{exact:true}).uncheck()
 await manager.getByLabel('Account number',{exact:true}).fill('00123456')
 await manager.getByRole('button',{name:'Add bank account',exact:true}).click()
 await expect(manager.getByRole('row').filter({hasText:name})).toBeVisible()
 await expect(manager.getByRole('button',{name:'Get started',exact:true})).toHaveCount(0)
 const list=page.getByRole('region',{name:'Bank accounts list',exact:true})
 await expect(list.getByRole('row').filter({hasText:name}).getByRole('cell',{name:'00123456',exact:true})).toBeVisible()
 for(const width of [1440,768,390]){
  await page.setViewportSize({width,height:900})
  const panel=await manager.boundingBox(),table=await list.boundingBox()
  expect(Math.abs(panel!.width-table!.width)).toBeLessThan(2)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
  await page.screenshot({path:test.info().outputPath(`bank-accounts-${width}.png`),fullPage:true})
 }
 await page.setViewportSize({width:1280,height:900})
 const status=await (await page.request.get('/api/accounts/setup')).json(),bank=status.banks.find((b:{name:string})=>b.name===name)
 const today=new Date().toISOString().slice(0,10),raw=Buffer.from('%PDF-1.4\nIndependent synthetic opening statement\n%%EOF')
 const evidence=await page.request.post('/api/reports/three-way/statement-evidence',{multipart:{bank_id:bank.id,reconciliation_date:today,import_transactions:'false',file:{name:'guided-opening.pdf',mimeType:'application/pdf',buffer:raw}}})
 expect(evidence.status()).toBe(200)
 const verified=await page.request.post('/api/reports/three-way/openings',{data:{firm_bank_account_id:bank.id,as_of:today,evidence_ids:[(await evidence.json()).evidence.id],cashbook_balance_pence:0,statement_balance_pence:0,reference:'Synthetic opening statement',reason:'Verified empty bank for retained-document lifecycle test',outstanding:{}}})
 expect(verified.status()).toBe(200)
 const verifiedStatus=await (await page.request.get('/api/accounts/setup')).json()
 bank.opening_id=verifiedStatus.banks.find((b:{id:string})=>b.id===bank.id).opening_id
 await page.reload();await accounts(page).click()
 await page.getByRole('tab',{name:'Documents',exact:true}).click()
 const docs=page.getByRole('region',{name:'Accounting documents',exact:true})
 await docs.getByRole('combobox',{name:'Document bank',exact:true}).selectOption(bank.id)
 await expect(docs.getByRole('row').filter({hasText:'guided-opening.pdf'})).toBeVisible()
 await expect(docs.getByRole('row').filter({hasText:'Verified opening reconciliation'})).toBeVisible()
 const downloadEvent=page.waitForEvent('download');await docs.getByRole('row').filter({hasText:'guided-opening.pdf'}).getByRole('button',{name:'Download',exact:true}).click()
 const download=await downloadEvent,stream=await download.createReadStream(),chunks:Buffer[]=[];for await(const chunk of stream!)chunks.push(Buffer.from(chunk));expect(Buffer.concat(chunks)).toEqual(raw)
 expect(await docs.getByRole('button',{name:/delete|remove|edit/i}).count()).toBe(0)
 await page.getByRole('tab',{name:'Bank accounts',exact:true}).click()
 await manager.getByRole('row').filter({hasText:name}).getByRole('button',{name:'Deactivate',exact:true}).click()
 await expect(manager.getByRole('row').filter({hasText:name})).toContainText('inactive')
 await page.getByRole('tab',{name:'Documents',exact:true}).click()
 await docs.getByRole('combobox',{name:'Document bank',exact:true}).selectOption(bank.id)
 await expect(docs.getByRole('row').filter({hasText:'guided-opening.pdf'})).toBeVisible()
 const original=(await (await page.request.get(`/api/accounts/documents?bank_id=${bank.id}&kind=statement`)).json()).items[0]
 for(const method of ['patch','delete'] as const){const r=await page.request[method](`/api/accounts/documents/${original.id}/download`,{data:{title:'Changed'}});expect(r.status()).toBe(405)}
 await page.reload();await accounts(page).click();await page.getByRole('tab',{name:'Bank accounts',exact:true}).click()
 await manager.getByRole('row').filter({hasText:name}).getByRole('button',{name:'Activate',exact:true}).click()
 await expect(manager.getByRole('row').filter({hasText:name}).getByRole('button',{name:'Deactivate',exact:true})).toBeVisible()
 const restored=await (await page.request.get('/api/accounts/setup')).json()
 expect(restored.banks.find((b:{id:string})=>b.id===bank.id).opening_id).toBe(bank.opening_id)
})
