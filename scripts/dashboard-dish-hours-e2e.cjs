// Browser walk-through of hours on a single dish: a guest puts it on their Order, a manager gives it
// hours that exclude now and publishes, and the guest's page no longer shows it while the Order marks
// it "Not available now". Needs Playwright (not a project dependency) and a freshly seeded local
// stack: `npm run seed`, `npm run dev`, `npm run dashboard`, then
// `node scripts/dashboard-dish-hours-e2e.cjs <qr token>`.
const { chromium, devices } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const token = process.argv[2];
if (!token) throw new Error('Pass a QR token from `npm run seed`.');
const BASE = process.env.BASE ?? 'http://localhost:5173';
const GUEST = `${process.env.GUEST ?? 'http://127.0.0.1:8787'}/m/${token}?lang=en`;
const shots = process.env.SHOTS ?? '.data/e2e-dish-hours';
fs.mkdirSync(shots, { recursive: true });
const errors = [];

// A one-hour window starting three hours from now, branch (Cairo) time: never on during this run.
const cairo = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const START = cairo(new Date(Date.now() + 3 * 3600e3)).slice(0, 2) + ':00';
const END = cairo(new Date(Date.now() + 4 * 3600e3)).slice(0, 2) + ':00';

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  const phoneCtx = await b.newContext({ ...devices['iPhone 13'] });
  const phone = await phoneCtx.newPage();
  for (const p of [page, phone]) {
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    p.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push('console: ' + m.text()));
    p.on('dialog', (d) => d.accept());
  }
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };
  const dialog = page.locator('.dialog');
  let dish = { id: '', name: '' };

  await step('guest puts the first dish on their Order', async () => {
    await phone.goto(GUEST);
    const card = phone.locator('[data-product-id]').first();
    dish = { id: await card.getAttribute('data-product-id'), name: (await card.locator('h3').textContent()).trim() };
    await card.locator('.qadd').click();
  });

  await step('owner signs in and opens the catalog', async () => {
    await page.goto(`${BASE}/sign-in`);
    await page.fill('input[type=email]', 'owner1@local.test');
    await page.fill('input[type=password]', 'local-test-password');
    await page.click('button.primary');
    await page.waitForSelector('.dish-row');
    await page.click('nav >> text=Catalog and master prices');
    await page.fill('input[type=search]', dish.name);
  });

  await step(`gives "${dish.name}" hours ${START}–${END}`, async () => {
    const row = page.locator('tr', { hasText: dish.name }).first();
    await row.locator('button:has-text("Hours")').click();
    await dialog.locator('text=Only at certain hours').click();
    await dialog.locator('input[type=time]').first().fill(START);
    await dialog.locator('input[type=time]').nth(1).fill(END);
    await page.screenshot({ path: `${shots}/01-dish-hours-dialog.png` });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('.notice-success');
    await row.locator(`text=Hours: Every day ${START}–${END}`).waitFor();
    await page.screenshot({ path: `${shots}/02-catalog-with-hours.png` });
  });

  await step('preview shows the dish only inside its hours', async () => {
    await page.click('nav >> text=Preview and publish');
    await page.locator('text=hours set or changed').first().waitFor();
    // A dish can sit in two sections, so it can appear twice in the preview.
    await page.fill('.preview-when input', `2026-10-08T${START}`);
    await page.frameLocator('iframe').locator(`[data-product-id="${dish.id}"]`).first().waitFor();
    await page.fill('.preview-when input', `2026-10-08T${END}`);
    await page.frameLocator('iframe').locator(`[data-product-id="${dish.id}"]`).first().waitFor({ state: 'detached' });
    await page.screenshot({ path: `${shots}/03-preview-outside-hours.png` });
    await page.click('.preview-when >> text=Now');
  });

  await step('publishes', async () => {
    await page.click('button:has-text("Publish to guests")');
    await page.waitForSelector('.notice-success');
  });

  await step('guest page hides the dish and the Order marks it', async () => {
    await phone.reload();
    if (await phone.locator(`[data-product-id="${dish.id}"]`).count()) throw new Error('dish still shown outside its hours');
    const next = JSON.parse(await phone.locator('#menu-schedule').textContent()).nextChange;
    if (!next) throw new Error('no next boundary for the dish');
    await phone.screenshot({ path: `${shots}/04-guest-menu.png` });
    await phone.click('#orderbtn');
    await phone.locator('.line.gone', { hasText: dish.name }).locator('text=Not available now').waitFor();
    await phone.screenshot({ path: `${shots}/05-guest-order-marked.png` });
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
