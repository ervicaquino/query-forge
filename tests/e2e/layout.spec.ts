import { expect, test, type Page } from '@playwright/test';

async function checkLayout(page: Page) {
  const issues = await page.evaluate(() => {
    const problems: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) problems.push('Page overflow');

    const controls = Array.from(document.querySelectorAll<HTMLElement>(
      'a, button, select, textarea, input:not([type=file]), [role=button]',
    )).filter(el => el.offsetWidth);
    const boxes = controls.map(el => el.getBoundingClientRect());
    controls.forEach((el, i) => {
      const box = boxes[i];
      const name = el.dataset.testid || el.getAttribute('aria-label') || el.textContent;
      // Result columns scroll within the grid. Toolbars must fit the page.
      const outsidePage = !el.closest('table') && (box.left < 0 || box.right > innerWidth);
      if (outsidePage || (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 1)) {
        problems.push(`${name} clipped`);
      }
      if (box.height < 44 || box.width < 44) problems.push(`${name} too small`);
      for (const other of boxes.slice(i + 1)) {
        if (box.left < other.right && box.right > other.left &&
            box.top < other.bottom && box.bottom > other.top) {
          problems.push(`${name} overlaps another control`);
        }
      }
    });
    return problems;
  });
  expect(issues).toEqual([]);
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`Workbench controls at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const run = page.getByTestId('run-sql-btn');
    await expect(run).toBeEnabled({ timeout: 20_000 });
    await expect(run).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('samples')).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('heading', { name: 'Results' })).toBeInViewport();
    await expect(page.getByRole('link', { name: '← Ervic Labs' })).toHaveCount(1);
    await expect(page.locator('textarea')).toHaveCSS('font-family', /mono/i);
    await expect(page.locator('table')).toHaveCSS('font-family', /mono/i);
    await expect(page.getByRole('status').filter({ hasText: 'Results' })).toContainText(/rows.*ms/);
    await checkLayout(page);
    if (viewport.width === 390) {
      const schema = page.getByTestId('mobile-schema-toggle');
      await schema.click();
      await checkLayout(page);
      await schema.click();
    }

    await page.getByTestId('samples').selectOption({ index: 2 });
    await expect(page.getByTestId('auto-chart-canvas')).toHaveAttribute('data-chart-mode', 'heatmap');
    await checkLayout(page);
    await page.getByRole('button', { name: 'Table', exact: true }).click();
    await page.locator('textarea').fill('SELECT FROM');
    await run.click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Previous results' })).toBeVisible();
    await checkLayout(page);
    await page.locator('textarea').fill('SELECT 1 AS value WHERE false');
    await run.click();
    await expect(page.getByText('No rows returned')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await checkLayout(page);
  });
}
