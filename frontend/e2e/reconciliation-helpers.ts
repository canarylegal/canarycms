import {expect,type Page} from '@playwright/test'
export async function selectReconciliationBank(page:Page,bank:{id:string;name:string}){
 const flow=page.getByRole('region',{name:'Three-way reconciliation',exact:true})
 await flow.locator(`.reconciliationBankChoices input[value="${bank.id}"]`).check()
 const boxes=flow.locator('.reconciliationBankChoices input')
 for(let i=0;i<await boxes.count();i++)if(await boxes.nth(i).getAttribute('value')!==bank.id&&await boxes.nth(i).isChecked())await boxes.nth(i).uncheck()
}
export async function selectExistingStatement(page:Page,bank:{id:string;name:string},id:string){
 await selectReconciliationBank(page,bank)
 await expect(page.getByRole('button',{name:'1. Statement',exact:true})).toBeEnabled()
 if(await page.getByRole('button',{name:'Continue to matching',exact:true}).isEnabled())return
 await page.getByRole('combobox',{name:`Select an imported statement for ${bank.name}`,exact:true}).selectOption(id)
 await expect(page.getByRole('button',{name:'Continue to matching',exact:true})).toBeEnabled()
}
export async function selectAvailableStatement(page:Page){
 const banks=await (await page.request.get('/api/accounts/banking/bank-accounts?kind=client&active_only=false')).json()
 for(const bank of banks){
  const imports=await (await page.request.get(`/api/reports/three-way/statements?bank_id=${bank.id}`)).json()
  if(imports.length){await selectExistingStatement(page,bank,imports[0].id);return}
 }
 throw new Error('Read-only scrolling check needs an existing statement import in the test fixture')
}

export async function openingStatement(page:Page,bankId:string,date:string):Promise<string[]> {
 const response=await page.request.post('/api/reports/three-way/statement-evidence',{multipart:{bank_id:bankId,reconciliation_date:date,import_transactions:'false',file:{name:'synthetic-opening.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nSynthetic zero opening statement\n%%EOF')}}})
 expect(response.status()).toBe(200)
 return [(await response.json()).evidence.id]
}

export async function verifyEmptyTestBank(page:Page,bankId:string){
 const date=new Date(Date.now()-86400000).toISOString().slice(0,10)
 const response=await page.request.post('/api/reports/three-way/openings',{data:{firm_bank_account_id:bankId,as_of:date,evidence_ids:await openingStatement(page,bankId,date),cashbook_balance_pence:0,statement_balance_pence:0,reference:'Explicit synthetic zero opening',reason:'Verified empty bank for operational regression test',outstanding:{}}})
 expect(response.status()).toBe(200)
}
