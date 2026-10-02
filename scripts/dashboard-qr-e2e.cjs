// Browser walk-through of the QR code screen: table codes, printing, switching a lost card off and
// on, and renaming. Needs Playwright (not a project dependency) and a freshly seeded local stack:
// `npm run seed`, `npm run dev`, `npm run dashboard`, then `node scripts/dashboard-qr-e2e.cjs`.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = 'http://localhost:5173';
const shots = process.env.SHOTS ?? '.data/e2e-qr';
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
  const cards = page.locator('.qr-card');
  const card = (name) => page.locator(`.qr-card:has(strong:text-is("${name}"))`);
  const guest = async (name) => (await fetch(await card(name).locator('.qr-url').getAttribute('href'))).status;

  await step('owner signs in and opens QR codes', async () => {
    await page.goto(`${BASE}/sign-in`);
    await page.fill('input[type=email]', 'owner1@local.test');
    await page.fill('input[type=password]', 'local-test-password');
    await page.click('button.primary');
    await page.waitForSelector('.dish-row');
    await page.click('nav >> text=QR codes');
    await cards.first().waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('.qr-card img')].every((i) => i.complete && i.naturalWidth > 0));
  });

  await step('adds codes for tables 1-4 and the terrace', async () => {
    const before = await cards.count();
    await page.fill('input[placeholder="1-12, 20, Terrace 1"]', '1-4, Terrace');
    await page.waitForSelector('text=5 tables: 1, 2, 3, 4, Terrace');
    await page.click('button:has-text("Add table codes")');
    await page.waitForSelector('.notice-success >> text=5 new table codes');
    if ((await cards.count()) !== before + 5) throw new Error(`${await cards.count()} cards`);
    await page.screenshot({ path: `${shots}/01-tables.png`, fullPage: true });
  });

  await step('adding 3-6 keeps the printed 3 and 4', async () => {
    await page.fill('input[placeholder="1-12, 20, Terrace 1"]', '3-6');
    await page.click('button:has-text("Add table codes")');
    await page.waitForSelector('.notice-success >> text=2 new table codes. 2 tables already had their code');
  });

  await step('prints the new cards as one PDF', async () => {
    const link = page.locator('a:has-text("Print 2 table cards")');
    const res = await page.request.get(new URL(await link.getAttribute('href'), BASE).toString());
    if (!/pdf/.test(res.headers()['content-type'] ?? '')) throw new Error(res.headers()['content-type']);
    const svg = await page.request.get(new URL(await card('Table 1').locator('a:has-text("SVG")').getAttribute('href'), BASE).toString());
    if (!(await svg.text()).includes('<svg')) throw new Error('no svg');
  });

  await step('switching off a lost card stops it opening the menu, and on again', async () => {
    if ((await guest('Table 2')) !== 200) throw new Error('table 2 menu not open before');
    await card('Table 2').locator('text=Switch off').click();
    await page.waitForSelector('.qr-card.off:has(strong:text-is("Table 2"))');
    if ((await guest('Table 2')) === 200) throw new Error('still opens when off');
    await page.screenshot({ path: `${shots}/02-switched-off.png`, fullPage: true });
    await card('Table 2').locator('text=Switch on').click();
    await page.waitForSelector('.notice-success >> text=Switched back on');
    if ((await guest('Table 2')) !== 200) throw new Error('not back on');
  });

  await step('a switched-off card drops out of the print count', async () => {
    await card('Table 5').locator('text=Switch off').click();
    await page.waitForSelector('a:has-text("Print 1 table card")');
    await card('Table 6').locator('text=Switch off').click();
    await page.waitForSelector('a:has-text("Print all table cards")');
    await card('Table 5').locator('text=Switch on').click();
    await page.waitForSelector('.qr-card:not(.off):has(strong:text-is("Table 5"))');
    await card('Table 6').locator('text=Switch on').click();
    await page.waitForSelector('.qr-card:not(.off):has(strong:text-is("Table 6"))');
  });

  await step('renames the terrace code to table T1', async () => {
    await card('Table Terrace').locator('text=Rename').click();
    await page.locator('.dialog label:has-text("Table") input').fill('T1');
    await page.click('.dialog button.primary');
    await card('Table T1').waitFor();
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
