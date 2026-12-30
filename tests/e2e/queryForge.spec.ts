import { expect, test } from '@playwright/test';
import { DESKTOP_VIEWPORT, MOBILE_VIEWPORT } from '../../playwright.config';

test.describe('QueryForge E2E Workbench Verification', () => {
  test('Desktop 1280x800: loads 100k-row datasets with zero external requests, zero console errors, zero overflow, live SQL, virtualized 100k grid, charts & CSV upload', async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP_VIEWPORT);

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const externalRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1:4173') &&
        !url.startsWith('http://localhost:4173') &&
        !url.startsWith('blob:') &&
        !url.startsWith('data:')
      ) {
        externalRequests.push(url);
      }
    });

    await page.goto('/');

    // 1. Verify SEO hygiene & visible Ervic Labs backlink
    const backlink = page.getByTestId('ervic-labs-link');
    await expect(backlink).toBeVisible();
    await expect(backlink).toHaveText('← Ervic Labs');
    await expect(backlink).toHaveAttribute('href', 'https://erviclabs.com');

    const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
    expect(canonical).toBe('https://query-forge.erviclabs.com/');
    const ogTitle = await page.locator('meta[property="og:title"]').getAttribute('content');
    expect(ogTitle).toContain('QueryForge');
    const ogDesc = await page.locator('meta[property="og:description"]').getAttribute('content');
    expect(ogDesc).toContain('DuckDB-WASM');

    const robotsRes = await page.request.get('/robots.txt');
    expect(robotsRes.status()).toBe(200);
    expect(await robotsRes.text()).toContain('User-agent: *');

    // 2. Wait for DuckDB-WASM boot + all three 100k tables in Schema Inspector
    await expect(page.getByTestId('schema-table-ecommerce_orders')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('schema-table-bay_area_trips')).toBeVisible();
    await expect(page.getByTestId('schema-table-saas_telemetry')).toBeVisible();
    await expect(page.getByTestId('execution-ms-readout')).toContainText('ms');

    // 3. Stream all 100,000 rows into the virtualized grid and verify DOM virtualization + scrolling + sorting + search
    await page.getByTestId('stream-100k-btn').click();
    await expect(page.getByTestId('grid-row-count')).toContainText('Showing 100,000 rows', {
      timeout: 15_000,
    });

    // Ensure DOM only mounts virtualized window (< 90 rows), not 100,000 <tr> elements
    const renderedRows = await page.locator('tbody tr.qf-tr').count();
    expect(renderedRows).toBeGreaterThan(5);
    expect(renderedRows).toBeLessThan(90);

    // Scroll deep into the 100,000-row virtualized viewport
    const gridViewport = page.getByTestId('virtualized-grid-viewport');
    await gridViewport.evaluate((el) => {
      el.scrollTop = 1_600_000; // ~row 50,000
      el.dispatchEvent(new Event('scroll'));
    });
    await expect
      .poll(async () =>
        Number(await page.locator('tbody tr.qf-tr').first().getAttribute('data-row-index')),
      )
      .toBeGreaterThan(40_000);

    // Sort by net_revenue and verify aria-sort updates
    await page.getByTestId('sort-col-net_revenue').click();
    await expect(page.locator('th[aria-sort="ascending"]')).toHaveCount(1);

    // Quick search filter
    await page.getByTestId('grid-quick-search').fill('Enterprise');
    await expect(page.getByTestId('grid-row-count')).toContainText('of 100,000 rows');
    await page.getByTestId('grid-quick-search').fill('');

    // 4. Switch datasets & toggle Auto-Chart modes (Bar, Line, Area, Scatter, Cohort/Heatmap) + PNG/CSV exports
    await page.getByTestId('dataset-pill-bay_area_trips').click();
    await expect(page.getByTestId('grid-row-count')).toContainText('Showing 24 rows');

    for (const mode of ['bar', 'line', 'area', 'scatter', 'heatmap'] as const) {
      await page.getByTestId(`chart-mode-${mode}`).click();
      await expect(page.getByTestId('auto-chart-canvas')).toHaveAttribute('data-chart-mode', mode);
    }

    // Hover canvas center to trigger interactive tooltip on heatmap
    const canvas = page.getByTestId('auto-chart-canvas');
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5);
      await expect(page.getByTestId('chart-tooltip')).toBeVisible();
    }

    // Verify CSV download trigger
    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-csv-btn').click(),
    ]);
    expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);

    // Verify PNG chart export download trigger
    const [pngDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-chart-png').click(),
    ]);
    expect(pngDownload.suggestedFilename()).toMatch(/\.png$/);

    // 5. Upload custom CSV file & verify Parquet roundtrip demo
    await page.getByTestId('file-upload-input').setInputFiles({
      name: 'custom_kpi.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('segment,arr_usd,retention_pct\nEnterprise,420000,97.4\nGrowth,185000,92.1\n'),
    });
    await expect(page.getByTestId('schema-table-custom_kpi')).toBeVisible();
    await expect(page.getByTestId('grid-row-count')).toContainText('Showing 2 rows');

    await page.getByTestId('demo-parquet-btn').click();
    await expect(page.getByTestId('schema-table-parquet_revenue_cube')).toBeVisible();
    await expect(page.getByTestId('grid-row-count')).toContainText('Showing 24 rows');

    // 6. Confirm zero horizontal overflow, zero external calls, and zero console/page errors
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);
    expect(externalRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Mobile 390x844: loads cleanly, queries SaaS 100k dataset, toggles mobile schema inspector, zero overflow & zero errors', async ({
    page,
  }) => {
    await page.setViewportSize(MOBILE_VIEWPORT);

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.goto('/');

    await expect(page.getByTestId('ervic-labs-link')).toBeVisible();
    await expect(page.getByTestId('execution-ms-readout')).toContainText('ms', {
      timeout: 20_000,
    });

    // Open mobile schema drawer and confirm all 3 preloaded 100k tables are accessible
    const schemaToggle = page.getByTestId('mobile-schema-toggle');
    await expect(schemaToggle).toBeVisible();
    await schemaToggle.click();
    await expect(page.getByTestId('schema-table-saas_telemetry')).toBeVisible();
    await schemaToggle.click();

    // Switch to SaaS Usage Telemetry (100k) and run custom SQL query
    await page.getByTestId('dataset-pill-saas_telemetry').click();
    await expect(page.getByTestId('grid-row-count')).toContainText('Showing 6 rows');

    const editor = page.getByTestId('sql-editor-textarea');
    await editor.fill(
      'SELECT plan_tier, COUNT(*)::INT AS events, ROUND(QUANTILE_CONT(latency_ms, 0.95), 2) AS p95_ms FROM saas_telemetry GROUP BY plan_tier ORDER BY events DESC;',
    );
    await page.getByTestId('run-sql-btn').click();
    await expect(page.getByTestId('grid-row-count')).toContainText('Showing 4 rows');

    const overflowPx = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflowPx).toBeLessThanOrEqual(0);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
