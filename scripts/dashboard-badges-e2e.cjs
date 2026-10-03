// Browser walk-through of dish badges and dietary tags: an Owner tags dishes in the catalog and
// publishes, then a guest sees the badges on the cards and in the dish sheet, and filters by the
// dietary chip in both languages. Needs Playwright (not a project dependency) and a freshly seeded
// local stack: `npm run seed`, `npm run dev`, `npm run dashboard`, then
// `node scripts/dashboard-badges-e2e.cjs <branch A qr token>`.
const { chromium, devices } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const token = process.argv[2];
if (!token) throw new Error('Pass the Test Branch A QR token from `npm run seed`.');
const BASE = process.env.BASE ?? 'http://localhost:5173';
const GUEST = `${process.env.GUEST ?? 'http://127.0.0.1:8787'}/m/${token}`;
const shots = process.env.SHOTS ?? '.data/e2e-badges';
fs.mkdirSync(shots, { recursive: true });
const errors = [];

(async () => {
  const b = await chromium.launch();
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };
  // While filtering, every dish left on screen carries the dietary tag (a dish in two sections shows twice).
  const onlyVeg = () => {
    const shown = [...document.querySelectorAll('.dish:not([hidden])')].filter((d) => !d.closest('.cat[hidden]'));
    return shown.length > 0 && shown.length < document.querySelectorAll('.dish').length && shown.every((d) => d.querySelector('.tag.diet'));
  };
  const watch = (page) => {
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::/.test(m.text()) && errors.push('console: ' + m.text()));
  };

  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  watch(page);
  await page.goto(`${BASE}/sign-in`);
  await page.fill('input[type=email]', 'owner1@local.test');
  await page.fill('input[type=password]', 'local-test-password');
  await page.click('button.primary');
  await page.waitForSelector('.dish-row');
  const dialog = page.locator('.dialog');
  const tagged = {};

  const tag = async (section, index, chips) => {
    const row = page.locator(`section.card:has(h2:has-text("${section}")) tbody tr`).nth(index);
    const name = (await row.locator('td').first().innerText()).split('\n')[0].trim();
    await row.locator('.dish-tags button.link').click();
    for (const c of chips) await dialog.locator(`.chip:has-text("${c}")`).click();
    return name;
  };

  await step('tags a grill dish as new, bestseller and spicy', async () => {
    await page.click('nav >> text=Catalog and master prices');
    await page.waitForSelector('section.card');
    tagged.grill = await tag('Signature Plates', 0, ['New', 'Bestseller', 'Spicy']);
    await page.screenshot({ path: `${shots}/01-tag-dialog.png` });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('.notice-success >> text=Saved tags for');
  });

  await step('tags two salads vegetarian', async () => {
    tagged.salad = await tag('Salads', 0, ['Vegetarian']);
    await dialog.locator('button.primary').click();
    await page.waitForSelector('.notice-success >> text=Saved tags for');
    await tag('Salads', 1, ['Vegetarian']);
    await dialog.locator('button.primary').click();
    await page.waitForSelector('.notice-success >> text=Saved tags for');
    const row = page.locator('section.card:has(h2:has-text("Salads")) tbody tr').first();
    if (!(await row.locator('.pill:has-text("Vegetarian")').count())) throw new Error('no Vegetarian pill on the row');
    await page.locator('section.card:has(h2:has-text("Salads"))').screenshot({ path: `${shots}/02-catalog-tags.png` });
  });

  await step('lists the tags in the changes and publishes', async () => {
    await page.click('nav >> text=Preview and publish');
    await page.waitForSelector('text=badges or dietary tags changed');
    await page.screenshot({ path: `${shots}/03-publish-changes.png`, fullPage: true });
    await page.click('button:has-text("Publish to guests")');
    await page.waitForSelector('.notice-success');
  });

  const phone = await b.newContext({ ...devices['iPhone 13'], locale: 'en-GB' });
  const guest = await phone.newPage();
  watch(guest);

  await step('guest sees the badges on the dish card', async () => {
    await guest.goto(`${GUEST}?lang=en`);
    await guest.waitForLoadState('networkidle');
    const card = guest.locator('.dish', { hasText: tagged.grill }).first();
    for (const t of ['New', 'Bestseller', 'Spicy']) if (!(await card.locator(`.tag:has-text("${t}")`).count())) throw new Error(`no ${t} badge`);
    await card.scrollIntoViewIfNeeded();
    await guest.screenshot({ path: `${shots}/04-guest-card.png` });
  });

  await step('guest filters by Vegetarian: only tagged dishes stay', async () => {
    await guest.evaluate(() => scrollTo(0, 0));
    const chip = guest.locator('.diet-chip:has-text("Vegetarian")');
    if ((await guest.locator('.diet-chip').count()) !== 1) throw new Error('expected exactly one dietary chip');
    await chip.click();
    await guest.waitForFunction(onlyVeg);
    if (!(await guest.locator('#chips').isHidden())) throw new Error('section chips should hide while filtering');
    await guest.screenshot({ path: `${shots}/05-guest-vegetarian.png` });
  });

  await step('the filter works with search', async () => {
    await guest.fill('#q', 'zzz-no-dish');
    await guest.waitForSelector('#empty:not([hidden])');
    await guest.fill('#q', '');
    await guest.waitForFunction(onlyVeg);
  });

  await step('the dish sheet shows the dietary tag', async () => {
    await guest.locator('.dish:not([hidden])').first().locator('h3').click();
    await guest.waitForSelector('.sheet .tag.diet');
    await guest.screenshot({ path: `${shots}/06-guest-sheet.png` });
    await guest.keyboard.press('Escape');
    await guest.waitForTimeout(400);
  });

  await step('switching to Arabic keeps the filter, right to left', async () => {
    await guest.click('#lang');
    await guest.waitForSelector('html[dir=rtl]');
    await guest.waitForTimeout(2200);
    await guest.waitForSelector('.diet-chip[aria-pressed="true"]:has-text("نباتي")');
    if (!(await guest.evaluate(onlyVeg))) throw new Error('filter lost on language switch');
    await guest.screenshot({ path: `${shots}/07-guest-ar.png` });
    await guest.click('.diet-chip');
    await guest.waitForFunction(() => !document.querySelector('.dish[hidden]'));
    const card = guest.locator('.dish', { has: guest.locator('.tag:has-text("حار")') }).first();
    await card.scrollIntoViewIfNeeded();
    await guest.screenshot({ path: `${shots}/08-guest-ar-card.png` });
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
