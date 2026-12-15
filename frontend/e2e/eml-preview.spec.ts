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

test('HTML email stays sandboxed and blocks remote content until explicitly allowed', async ({ page }) => {
  await login(page)
  await page.getByRole('row').filter({ hasText: '900001' }).dblclick()
  const name = `html-preview-${Date.now()}.eml`
  const remote = 'https://tracker.example.test/qa-pixel.png'
  let remoteRequests = 0
  await page.route(remote, async route => {
    remoteRequests++
    await route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64') })
  })
  const bytes = Buffer.from([
    'From: sender@example.com', 'To: reader@example.com',
    'Subject: QA HTML preview', 'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: 8bit', '',
    `<p><strong>Client’s fee: €100</strong></p><img src="${remote}" onerror="document.body.dataset.executed='yes'">`,
    '<script>document.body.dataset.executed="yes"</script><a href="javascript:alert(1)">Unsafe link</a>',
  ].join('\r\n'), 'utf8')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await (await chooser).setFiles({ name, mimeType: 'message/rfc822', buffer: bytes })
  await page.getByText(name, { exact: true }).dblclick()
  const iframe = page.locator('iframe[title="E-mail body"]')
  const body = page.frameLocator('iframe[title="E-mail body"]')
  await expect(body.locator('strong')).toHaveText('Client’s fee: €100')
  await expect(iframe).toHaveAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox')
  await expect(body.locator('script, [onerror]')).toHaveCount(0)
  await expect(body.locator('a')).not.toHaveAttribute('href', /javascript:/)
  await expect(body.locator('img')).not.toHaveAttribute('src', remote)
  expect(remoteRequests).toBe(0)
  await page.getByRole('button', { name: 'Load remote content', exact: true }).click()
  await expect(body.locator('img')).toHaveAttribute('src', remote)
  await expect.poll(() => remoteRequests).toBe(1)
  await expect(body.locator('script, [onerror]')).toHaveCount(0)
  await expect(body.locator('body')).not.toHaveAttribute('data-executed', 'yes')
  await page.screenshot({ path: test.info().outputPath('html-preview.png') })
})
