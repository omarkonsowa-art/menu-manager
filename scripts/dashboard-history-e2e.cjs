// Browser walk-through of version history, going back and catalog restore. Needs Playwright (not a
// project dependency) and a freshly seeded local stack: `npm run seed`, `npm run dev`,
// `npm run dashboard`, then `node scripts/dashboard-history-e2e.cjs`.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = 'http://localhost:5173';
const shots = process.env.SHOTS ?? '.data/e2e-history';
fs.mkdirSync(shots, { recursive: true });
const errors = [];

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::/.test(m.text()) && errors.push('console: ' + m.text()));
  page.on('dialog', (d) => d.accept());
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };
  const dialog = page.locator('.dialog');
  const versions = page.locator('.versions > li');
  let before = 0;

  await step('owner signs in', async () => {
    await page.goto(`${BASE}/sign-in`);
    await page.fill('input[type=email]', 'owner1@local.test');
    await page.fill('input[type=password]', 'local-test-password');
    await page.click('button.primary');
    await page.waitForSelector('.dish-row');
  });

  await step('changes a master price and publishes', async () => {
    await page.click('nav >> text=Catalog and master prices');
    await page.fill('input[type=search]', 'Pickles');
    await page.click('tr:has-text("Pickles") >> text=Edit');
    await page.fill('input[inputmode=decimal]', '360');
    await page.click('text=Save to draft');
    await page.waitForSelector('.notice-success');
    await page.click('nav >> text=Preview and publish');
    await page.waitForSelector('.change-group');
    await page.click('button:has-text("Publish to guests")');
    await page.waitForSelector('.notice-success');
  });

  await step('history lists the versions, the newest live with its price change', async () => {
    await page.click('text=All versions and going back');
    await page.waitForSelector('.versions');
    // The local seed publishes once or twice before this (banners republish), so count from here.
    before = await versions.count();
    if (before < 2) throw new Error(`${before} versions`);
    await versions.first().locator('.pill:has-text("Live now")').waitFor();
    await versions.first().locator('li:has-text("Pickles")').waitFor();
    await page.screenshot({ path: `${shots}/01-history.png`, fullPage: true });
  });

  await step('previews the first version as guests saw it', async () => {
    await versions.nth(1).locator('text=Preview').click();
    await dialog.frameLocator('iframe').locator('[data-product-id]').first().waitFor();
    await page.screenshot({ path: `${shots}/02-preview.png` });
    await dialog.locator('text=Close').click();
  });

  await step('goes back to the first version after seeing what changes', async () => {
    await versions.nth(1).locator('text=Go back to this').click();
    await dialog.locator('li:has-text("Pickles")').waitFor();
    await page.screenshot({ path: `${shots}/03-go-back.png` });
    await dialog.locator('button:has-text("Go back now")').click();
    await page.waitForSelector('.notice-success >> text=Guests now see the menu from');
    await versions.first().locator('.pill:has-text("Went back to")').waitFor();
    await versions.first().locator('.pill:has-text("Live now")').waitFor();
    if ((await versions.count()) !== before + 1) throw new Error(`${await versions.count()} versions, expected ${before + 1}`);
    await page.screenshot({ path: `${shots}/04-went-back.png`, fullPage: true });
  });

  await step('catalog history shows the 360 catalog as the draft', async () => {
    await page.click('nav >> text=Catalog history');
    await page.waitForSelector('.versions');
    await page.locator('.versions > li:has-text("Pickles") .pill:has-text("Same as the draft now")').waitFor();
    await page.screenshot({ path: `${shots}/05-catalog-history.png`, fullPage: true });
  });

  await step('puts the catalog back to the first version', async () => {
    await versions.last().locator('text=Put the catalog back to this').click();
    await page.screenshot({ path: `${shots}/06-restore-confirm.png` });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('.notice-success >> text=Catalog put back');
    await versions.last().locator('.pill:has-text("Same as the draft now")').waitFor();
    await page.screenshot({ path: `${shots}/07-restored.png`, fullPage: true });
  });

  await step('the branch draft now has nothing to publish', async () => {
    await page.click('nav >> text=Preview and publish');
    await page.waitForSelector('text=None. Guests see the current draft.');
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
