// Browser walk-through of the brand Design and Banners screens. Needs Playwright (not a project
// dependency) and a freshly seeded local stack: `npm run seed`, `npm run dev`, `npm run dashboard`,
// then `node scripts/dashboard-design-e2e.cjs`.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = 'http://localhost:5173';
const shots = process.env.SHOTS ?? '.data/e2e-design';
fs.mkdirSync(shots, { recursive: true });
const errors = [];

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  // Google Fonts is unreachable in some sandboxes; ignore network errors.
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::/.test(m.text()) && errors.push('console: ' + m.text()));
  page.on('dialog', (d) => d.accept());
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };
  const dialog = page.locator('.dialog');
  const bg = () => page.locator('.theme').evaluate((el) => getComputedStyle(el.querySelector('.t-head')).backgroundColor);

  await step('owner signs in', async () => {
    await page.goto(`${BASE}/sign-in`);
    await page.fill('input[type=email]', 'owner1@local.test');
    await page.fill('input[type=password]', 'local-test-password');
    await page.click('button.primary');
    await page.waitForSelector('.dish-row');
  });

  await step('design page shows the charcoal-gold template in use', async () => {
    await page.click('nav >> text=Menu Design');
    await page.waitForSelector('.template.on >> text=Charcoal & gold');
    await page.screenshot({ path: `${shots}/01-design.png` });
  });

  await step('changing a color updates the preview before saving', async () => {
    const before = await bg();
    await page.locator('label.color:has-text("Header band") input').first().evaluate((el) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(el, '#123a5c');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const after = await bg();
    if (before === after || after !== 'rgb(18, 58, 92)') throw new Error(`header stayed ${after}`);
  });

  await step('layout and type changes show in the preview', async () => {
    await page.locator('label:has-text("Dishes") select').selectOption('grid');
    await page.waitForSelector('.theme.theme-grid');
    await page.locator('label:has-text("Headings font") select').selectOption('el-messiri');
    await page.screenshot({ path: `${shots}/02-design-edited.png` });
  });

  await step('saves with the revision', async () => {
    await page.click('button:has-text("Save draft")');
    await page.waitForSelector('.notice-success >> text=Draft saved');
    if (!(await page.locator('button:has-text("Save draft")').isDisabled())) throw new Error('still dirty after save');
  });

  await step('a stale edit is refused, keeping the unsaved change', async () => {
    // Another editor saves underneath us.
    const rev = await page.evaluate(() => fetch('/api/brands/' + location.pathname.split('/')[2] + '/design').then((r) => r.json()).then((d) => d.revision));
    await page.evaluate((revision) => fetch('/api/brands/' + location.pathname.split('/')[2] + '/design', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision, branding: { radius: 6 } }) }), rev);
    await page.locator('label:has-text("Shadows") select').selectOption('none');
    await page.click('button:has-text("Save draft")');
    await page.waitForSelector('.notice-error >> text=Someone else changed the design');
  });

  await step('creates a banner for a section', async () => {
    await page.click('nav >> text=Banners');
    await page.click('text=New banner');
    await dialog.locator('label:has-text("Headline (English)") input').fill('Lunch deal');
    await dialog.locator('label:has-text("Headline (عربي)") input').fill('عرض الغداء');
    await dialog.locator('label:has-text("Big badge text") input').fill('-20%');
    await dialog.locator('label:has-text("Tapping it opens") select').selectOption({ index: 2 });
    await page.screenshot({ path: `${shots}/03-new-banner.png` });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('tr:has-text("Lunch deal")');
    await page.screenshot({ path: `${shots}/04-banners.png` });
  });

  await step('releases the design to both branches', async () => {
    await page.click('nav >> text=Menu Design');
    await page.click('.design-tabs >> text=Publish');
    await page.waitForSelector('.release');
    await page.reload();
    await page.waitForSelector('.release');
    for (const box of await page.locator('.release input[type=checkbox]').all()) await box.check();
    await page.click('.release button:has-text("Publish design")');
    await page.click('.dialog button:has-text("Publish design")');
    await page.waitForSelector('.release .notice-success >> text=published to 2 branches');
    await page.waitForSelector('.release >> text=Up to date');
    await page.screenshot({ path: `${shots}/05-released.png`, fullPage: true });
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
