// Phone walk-through of the dashboard's moving parts: the slide-in menu, the brand / branch picker,
// a dish drawer, a pop-up and Menu Design. Needs the local stack (see dashboard-e2e.cjs).
// Usage: node scripts/dashboard-phone-walk.cjs [width] [lang en|ar] [scheme light|dark]
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright-core');
const fs = require('fs');
const BASE = 'http://localhost:5173';
const width = Number(process.argv[2] ?? 390);
const lang = process.argv[3] ?? 'en';
const scheme = process.argv[4] ?? 'light';
const shots = process.env.SHOTS ?? `.data/phone-walk/${width}-${lang}-${scheme}`;
fs.mkdirSync(shots, { recursive: true });
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
  const ctx = await b.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme });
  await ctx.addInitScript((l) => localStorage.setItem('menu-manager:lang', l), lang);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); await page.waitForTimeout(400); await page.screenshot({ path: `${shots}/${name}.png` }); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth);
  await step('00-sign-in', async () => { await page.goto(`${BASE}/sign-in`); });
  await page.fill('input[type=email]', 'owner1@local.test');
  await page.fill('input[type=password]', 'local-test-password');
  await page.click('button.primary');
  await page.waitForSelector('.dish-row, tr.item');
  await step('01-menu-open', async () => { await page.click('.menu-toggle'); await page.waitForSelector('.sidebar.open'); });
  await step('02-menu-closed', async () => { await page.click('.sidebar .nav-close'); await page.waitForTimeout(300); if (await page.isVisible('.sidebar a[href$="/catalog"]')) throw new Error('menu still visible'); });
  await step('03-scope-picker', async () => { await page.click('.scope-btn.scope-branch'); await page.waitForSelector('.scope-panel'); });
  await page.keyboard.press('Escape'); await page.mouse.click(5, 400);
  await step('04-sold-out', async () => { const row = page.locator('tr.item').first(); await row.locator('.avail-switch button').nth(1).click(); await page.waitForTimeout(600); });
  await step('05-row-menu', async () => { await page.locator('tr.item .row-more').first().click(); });
  await page.keyboard.press('Escape'); await page.mouse.click(5, 400);
  await step('06-catalog-drawer', async () => { await page.click('.menu-toggle'); await page.click('.sidebar a[href$="/catalog"]'); await page.waitForSelector('tr.item'); await page.locator('tr.item .item-name').first().click(); await page.waitForSelector('.drawer'); });
  await step('07-drawer-scrolled', async () => { await page.evaluate(() => { const d = document.querySelector('.drawer-body') || document.querySelector('.drawer'); d.scrollTop = 900; }); });
  await page.keyboard.press('Escape');
  await step('08-new-offer', async () => { await page.goto(page.url().replace(/catalog.*/, 'offers')); await page.click('button.primary'); await page.waitForTimeout(500); });
  await step('09-design', async () => { await page.goto(page.url().replace(/offers.*/, 'design')); await page.waitForSelector('.design-grid'); });
  await step('10-design-preview', async () => { await page.locator('.design-preview').scrollIntoViewIfNeeded(); });
  console.log('scrollWidth', await wide(), 'errors', errors.length ? errors : 'none', 'failed', failed);
  await b.close();
})();
