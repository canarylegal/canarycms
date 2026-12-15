import { test, expect } from '@playwright/test'
import { login, caseId } from './core-helpers'

test('UTF-8 saved email retains source bytes and readable body in the real preview', async ({ page }) => {
  await login(page)
  const id = await caseId(page.request)
  await page.getByRole('row').filter({ hasText: '900001' }).dblclick()
  const name = `utf8-preview-${Date.now()}.eml`
  const expected = 'The client’s fee is €100 — agreed.'
  const bytes = Buffer.from([
    'From: sender@example.com',
    'To: reader@example.com',
    'Subject: QA unicode preview',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '', expected, '',
  ].join('\r\n'), 'utf8')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await (await chooser).setFiles({ name, mimeType: 'message/rfc822', buffer: bytes })
  await expect(page.getByText(name, { exact: true })).toBeVisible()
  const files = await (await page.request.get(`/api/cases/${id}/files`)).json() as { id: string; original_filename: string }[]
  const file = files.find(item => item.original_filename === name)
  expect(file).toBeDefined()
  const raw = await page.request.get(`/api/cases/${id}/files/${file!.id}`)
  expect(raw.status()).toBe(200)
  expect(await raw.body()).toEqual(bytes)
  await page.getByText(name, { exact: true }).dblclick()
  await expect(page.getByRole('dialog')).toContainText(expected)
  await page.screenshot({ path: test.info().outputPath('utf8-preview.png') })
})
