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
