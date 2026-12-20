import {selectAvailableStatement} from './reconciliation-helpers'
import {expect,test} from '@playwright/test'

// Read-only: this check may also run against the authorised Lab/practice copies.
// It does not import, match, save, approve or change any financial record.
for(const viewport of [{width:1280,height:720},{width:1024,height:600},{width:390,height:844}]) {
  test(`reconciliation scrolls by wheel and keyboard at ${viewport.width}x${viewport.height}`,async({page})=>{
    const email=process.env.E2E_APPROVER_EMAIL,password=process.env.E2E_APPROVER_PASSWORD
    if(!email||!password)throw new Error('Read-only browser check requires authorised test credentials')
    await page.setViewportSize(viewport);await page.goto('/')
    await page.getByLabel('Email address',{exact:true}).fill(email);await page.getByLabel('Password',{exact:true}).fill(password)
    await page.getByRole('button',{name:'Sign in',exact:true}).click()
    await page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Reports',exact:true}).click()
    await page.locator('.reportsReportSelect .singleSelectDropdownTrigger').click()
    await page.getByRole('option',{name:'Client account reconcile',exact:true}).click()
    const register=page.getByRole('region',{name:'Stored reconciliation reports',exact:true})
    await expect(register).toBeVisible()
    const stored=await (await page.request.get('/api/reports/three-way/register')).json()
    await expect(register.getByLabel('Stored report count')).toContainText(`${stored.length} of ${stored.length} reports`)
    await expect(page.getByText('Saved reconciliations for this bank',{exact:true})).toHaveCount(0)
    await expect(page.getByText('Legacy firm-wide reconciliation records (not three-way)',{exact:true})).toHaveCount(0)
    await page.screenshot({path:test.info().outputPath('stored-report-list.png')})
    const draft=stored.find((r:{format:string,status:string})=>r.format==='three_way_v1'&&r.status==='draft')
    if(draft){
      await register.getByRole('combobox',{name:'Bank or scope',exact:true}).selectOption(draft.bank_id)
      await register.getByRole('combobox',{name:'Report status',exact:true}).selectOption('draft')
      await register.getByLabel('Search reports',{exact:true}).fill(draft.date)
      await register.getByRole('button',{name:'Continue',exact:true}).click()
      const editor=page.getByRole('region',{name:'Three-way reconciliation',exact:true})
      await editor.getByRole('button',{name:'1. Statement',exact:true}).click()
      await expect(editor.getByLabel('Reconciliation date',{exact:true})).toHaveValue(draft.date)
      await editor.getByRole('button',{name:'Back',exact:true}).click()
    }
    await page.getByRole('button',{name:'New reconciliation',exact:true}).click()
    const content=page.getByRole('region',{name:'Reconciliation content',exact:true})
    const flow=page.getByRole('region',{name:'Three-way reconciliation',exact:true})
    await expect(flow.getByRole('button',{name:'1. Statement',exact:true})).toBeEnabled()
    const checked=flow.locator('.reconciliationBankChoices input:checked')
    while(await checked.count())await checked.first().uncheck()
    await expect(flow.getByRole('button',{name:'2. Match',exact:true})).toBeDisabled()
    await selectAvailableStatement(page)
    for(const stage of ['1. Statement','2. Match','3. Review','4. Finalise']) {
      await flow.getByRole('button',{name:stage,exact:true}).click()
      await content.focus();await page.keyboard.press('Control+Home')
      await expect.poll(()=>content.evaluate(e=>e.scrollTop)).toBe(0)
      const geometry=await content.evaluate(e=>({client:e.clientHeight,total:e.scrollHeight,gutter:e.offsetWidth-e.clientWidth}))
      const box=(await content.boundingBox())!
      await page.mouse.move(box.x+box.width-30,box.y+box.height/2)
      if(geometry.total>geometry.client){
        await page.mouse.wheel(0,600)
        await expect.poll(()=>content.evaluate(e=>e.scrollTop)).toBeGreaterThan(0)
      }
      await page.keyboard.press('Control+End')
      await expect.poll(()=>content.evaluate(e=>Math.abs(e.scrollHeight-e.clientHeight-e.scrollTop))).toBeLessThanOrEqual(1)
      const last=stage==='1. Statement'?flow.getByRole('button',{name:'Continue to matching',exact:true}):stage==='2. Match'?flow.getByRole('button',{name:'Review balances and differences',exact:true}):stage==='3. Review'?flow.getByRole('button',{name:'Save three-way draft',exact:true}):flow.getByRole('button',{name:'Finalise reconciliation',exact:true})
      // Rounded scroll offsets and two fractional DOM edges can differ by up to two CSS pixels.
      await expect(last).toBeInViewport({ratio:0.95})
      const bounds=await last.evaluate(e=>{const r=e.getBoundingClientRect(),p=e.closest('.reportsPageBody')!.getBoundingClientRect();return {top:r.top-p.top,bottom:r.bottom-p.bottom}})
      expect(bounds.top).toBeGreaterThanOrEqual(-2);expect(bounds.bottom).toBeLessThanOrEqual(2)
      // No scrollIntoView/click on the bottom control: the user's scrolling must expose it.
      expect(await last.evaluate(e=>{const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return hit===e||e.contains(hit)})).toBe(true)
      if(stage==='3. Review')await page.screenshot({path:test.info().outputPath('review-scrolled-to-bottom.png')})
      await page.keyboard.press('Control+Home');await expect.poll(()=>content.evaluate(e=>e.scrollTop)).toBe(0)
    }
    await page.screenshot({path:test.info().outputPath('scrollbar-and-workflow.png')})
    await page.locator('.reportsReportSelect .singleSelectDropdownTrigger').click()
    await page.getByRole('option',{name:'Client & office balances',exact:true}).click()
    await expect(content).toHaveCount(0)
  })
}
