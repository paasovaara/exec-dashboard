import { expect, test } from '@playwright/test'

test('app loads and the Matrix view shows its four quadrants', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/matrix$/)
  await expect(page.getByRole('heading', { name: 'Eisenhower Matrix' })).toBeVisible()

  for (const name of [
    'Urgent & Important',
    'Important & Not Urgent',
    'Urgent & Not Important',
    'Not Important & Not Urgent',
  ]) {
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  }
})
