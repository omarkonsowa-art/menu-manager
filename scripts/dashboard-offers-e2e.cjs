// Browser walk-through of menus, hours, offers and PDF import in the dashboard. Needs Playwright (not
// a project dependency) and a freshly seeded local stack: `npm run seed`, `npm run dev`, `npm run dashboard`,
// then `node scripts/dashboard-offers-e2e.cjs`. The PDF step needs the API started with AI import on.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = 'http://localhost:5173';
const shots = process.env.SHOTS ?? '.data/e2e-offers';
fs.mkdirSync(shots, { recursive: true });
const errors = [];

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push('console: ' + m.text()));
  page.on('dialog', (d) => d.accept());
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };
  const dialog = page.locator('.dialog');

  await step('owner signs in', async () => {
    await page.goto(`${BASE}/sign-in`);
    await page.fill('input[type=email]', 'owner1@local.test');
    await page.fill('input[type=password]', 'local-test-password');
    await page.click('button.primary');
    await page.waitForSelector('.dish-row');
  });

  await step('creates two brand menus', async () => {
    await page.click('nav >> text=Menus');
    await page.waitForSelector('text=No menus yet');
    await page.click('text=New menu');
    await dialog.locator('input').first().fill('All day');
    await dialog.locator('input[dir=rtl]').fill('طول اليوم');
    for (const box of await dialog.locator('.check input').all()) await box.check();
    await dialog.locator('button.primary').click();
    await page.waitForSelector('.notice-success');
    await page.click('text=New menu');
    await dialog.locator('input').first().fill('Breakfast');
    await dialog.locator('input[dir=rtl]').fill('فطار');
    await dialog.locator('.check input').nth(0).check();
    await dialog.locator('.check input').nth(1).check();
    await page.screenshot({ path: `${shots}/01-new-menu.png` });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('tr:has-text("Breakfast")');
    await page.screenshot({ path: `${shots}/02-menus.png` });
  });

  await step('runs them at the branch with hours', async () => {
    await page.click('nav >> text=Menus and hours');
    await page.waitForSelector('text=Other brand menus');
    await page.click('li:has-text("All day") >> text=Run here');
    if (!(await dialog.locator('.check input').isChecked())) throw new Error('first menu should default to fallback');
    await dialog.locator('button.primary').click();
    await page.waitForSelector('tr:has-text("All day") >> text=Fallback');
    await page.click('li:has-text("Breakfast") >> text=Run here');
    await dialog.locator('text=Only at certain hours').click();
    await dialog.locator('.window .chip:has-text("Fri")').click();
    await dialog.locator('input[type=time]').first().fill('08:00');
    await dialog.locator('input[type=time]').nth(1).fill('12:00');
    await dialog.locator('input[inputmode=numeric]').fill('10');
    await page.screenshot({ path: `${shots}/03-run-menu.png` });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('tr:has-text("Breakfast") >> text=Sat–Thu 08:00–12:00');
    await page.screenshot({ path: `${shots}/04-menus-and-hours.png` });
  });

  await step('creates an offer on a section', async () => {
    await page.click('nav >> text=Offers');
    await page.click('text=New offer');
    await dialog.locator('input').first().fill('Lunch deal');
    await dialog.locator('input[inputmode=decimal]').fill('20');
    await dialog.locator('text=Every branch of the brand').click();
    await dialog.locator('.chips .chip').nth(2).click();
    await dialog.locator('input[type=search]').fill('kofta');
    await dialog.locator('.check-list .check').first().waitFor();
    await page.screenshot({ path: `${shots}/05-new-offer.png` });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('tr:has-text("Lunch deal") >> text=20% off');
  });

  await step('a tied offer blocks publishing', async () => {
    await page.click('text=New offer');
    await dialog.locator('input').first().fill('Clash');
    await dialog.locator('select').selectOption('amount_off');
    await dialog.locator('input[inputmode=decimal]').fill('5');
    await dialog.locator('text=Every branch of the brand').click();
    await dialog.locator('.chips .chip').nth(2).click();
    await dialog.locator('button.primary').click();
    await page.waitForSelector('tr:has-text("Clash")');
    await page.screenshot({ path: `${shots}/06-offers.png` });
    await page.click('nav >> text=Preview and publish');
    await page.waitForSelector('.notice-error >> text=Fix these before publishing');
    if (!(await page.locator('button:has-text("Publish to guests")').isDisabled())) throw new Error('publish should be disabled');
    await page.screenshot({ path: `${shots}/07-publish-blocked.png` });
  });

  await step('ending the tie unblocks publishing', async () => {
    await page.click('nav >> text=Offers');
    await page.click('tr:has-text("Clash") >> text=End');
    await page.waitForSelector('tr:has-text("Clash")', { state: 'detached' });
    await page.click('nav >> text=Preview and publish');
    await page.waitForSelector('.change-group');
    if (await page.locator('text=Fix these before publishing').count()) throw new Error('still blocked');
  });

  await step('preview shows the offer price struck through', async () => {
    await page.frameLocator('iframe').locator('s.was').first().waitFor();
    await page.screenshot({ path: `${shots}/08-preview-offer.png` });
  });

  await step('preview at Thursday 09:00 shows only breakfast, changing at noon', async () => {
    await page.fill('.preview-when input', '2026-10-08T09:00');
    await page.waitForSelector('text=Menus on: Breakfast. Changes next at 8 Oct, 12:00');
    await page.screenshot({ path: `${shots}/09-preview-breakfast.png` });
    await page.click('.preview-when >> text=Now');
  });

  await step('publishes', async () => {
    await page.click('button:has-text("Publish to guests")');
    await page.waitForSelector('.notice-success');
  });

  await step('PDF import shows the cost first, then page numbers', async () => {
    await page.click('nav >> text=Import a menu');
    await page.waitForSelector('text=Reading PDFs and photos');
    await page.setInputFiles('input[type=file]', { name: 'menu.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n1 0 obj << /Type /Pages /Kids [] /Count 2 >> endobj\n') });
    await page.click('text=See what it costs');
    await page.waitForSelector('text=Reading it should cost about');
    await page.screenshot({ path: `${shots}/10-import-estimate.png` });
    await page.click('button:has-text("Read it for up to")');
    await page.waitForSelector('text=Read by Claude for');
    await page.waitForSelector('.issue >> text=page 2');
    await page.screenshot({ path: `${shots}/11-import-result.png`, fullPage: true });
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
