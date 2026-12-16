import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { caseId, login } from './core-helpers'

for (const kind of ['Letter', 'Document', 'E-mail', 'Quote']) {
  test(`${kind} defaults to all clients and preserves explicit contact choices`, async ({ page }) => {
    page.setDefaultTimeout(15_000)
    await login(page)
    const id = await caseId(page.request)
    // A fresh CI matter has no contacts; do not depend on prior manual lab setup.
    const created = await page.request.post('/api/contacts', { data: {
      type: 'person', name: `Compose client ${randomUUID()}`, first_name: 'Compose', last_name: 'Client',
    } })
    expect(created.status(), await created.text()).toBe(201)
    const globalContact = await created.json()
    let client: { id: string; name: string } | undefined
    try {
      const linked = await page.request.post(`/api/cases/${id}/contacts`, { data: {
        contact_id: globalContact.id, matter_contact_type: 'client',
      } })
      expect(linked.status(), await linked.text()).toBe(201)
      client = await linked.json() as { id: string; name: string }
      // Inspect requests without creating documents or launching/sending e-mail.
      const requests: Record<string, unknown>[] = []
      await page.route(`**/api/cases/${id}/files/**`, async route => {
        if (route.request().method() === 'POST' && /\/(compose-office|compose-quote|email-mailto|email-drafts\/m365)$/.test(new URL(route.request().url()).pathname)) {
          requests.push(route.request().postDataJSON())
          await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ detail: 'Contact selection test: creation intentionally intercepted' }) })
        } else await route.continue()
      })
      await page.goto(`/case/${id}`)
      for (const choice of ['All clients', 'None', client.name, 'All clients']) {
        await page.getByRole('button', { name: 'New', exact: true }).click()
        await page.getByRole('menuitem', { name: kind, exact: true }).click()
        await page.getByRole('dialog').getByRole('button', { name: 'Continue', exact: true }).click()
        const dialog = page.getByRole('dialog')
        const picker = dialog.locator('.singleSelectDropdownField').filter({ hasText: 'Matter contact' }).getByRole('button', { name: /All clients/ })
        await expect(picker).toBeVisible()
        await picker.click()
        await expect(page.getByRole('option', { name: 'None', exact: true })).toBeVisible()
        await page.getByRole('option').filter({ has: page.locator('.singleSelectDropdownOptionLabel', { hasText: choice }) }).first().click()
        const before = requests.length
        await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
        if (kind === 'Quote') await dialog.getByRole('button', { name: 'Create quote', exact: true }).click()
        await expect.poll(() => requests.length).toBe(before + 1)
        expect(requests[before]).toMatchObject({
          precedent_merge_all_clients: choice === 'All clients',
          case_contact_id: choice === client.name ? client.id : null,
          global_contact_id: null,
        })
        if (kind === 'Document') expect(requests[before]).toMatchObject({ compose_office_role: 'document', original_filename: 'Document.docx' })
        // Reopening in the same page must reset an explicit choice to All clients.
        const close = page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true })
        if (kind === 'Quote') await close.click()
        else await expect(page.getByRole('dialog')).toHaveCount(0)
        if (kind !== 'Quote') await page.getByRole('alertdialog').getByRole('button', { name: 'OK', exact: true }).click()
      }
    } finally {
      if (client) expect((await page.request.delete(`/api/cases/${id}/contacts/${client.id}`)).status()).toBe(204)
      expect((await page.request.delete(`/api/contacts/${globalContact.id}`)).status()).toBe(204)
    }
  })
}
