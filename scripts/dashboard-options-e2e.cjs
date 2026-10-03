// Browser walk-through of sizes and extras: giving a dish a required choice and limited extras in the
// catalog (with a clear error for impossible limits), marking one option sold out at a branch, and
// the guest page enforcing the limits before the dish goes on the Order.
// Needs Playwright (not a project dependency) and a freshly seeded local stack:
// `npm run seed`, `npm run dev`, `npm run dashboard`, then `node scripts/dashboard-options-e2e.cjs`.
// BASE points at the dashboard when it runs on another port.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = process.env.BASE ?? 'http://localhost:5173';
const shots = process.env.SHOTS ?? '.data/e2e-options';
fs.mkdirSync(shots, { recursive: true });
const errors = [];

(async () => {
  const b = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::/.test(m.text()) && errors.push('console: ' + m.text()));
  page.on('dialog', (d) => d.accept());
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };
  const call = (method, path, body) => page.evaluate(async ([m, p, bd]) => {
    const r = await fetch(`/api${p}`, { method: m, headers: bd ? { 'content-type': 'application/json' } : {}, body: bd ? JSON.stringify(bd) : undefined });
    return r.json();
  }, [method, path, body]);
  let brandId, branchId, dish, menuUrl;
  const dialog = () => page.locator('form.dialog');

  await step('owner signs in and opens Sizes and extras for a plain dish', async () => {
    await page.goto(`${BASE}/sign-in`);
    await page.fill('input[type=email]', 'owner1@local.test');
    await page.fill('input[type=password]', 'local-test-password');
    await page.click('button.primary');
    await page.waitForSelector('.dish-row');
    await page.click('nav >> text=Catalog and master prices');
    await page.waitForSelector('table.table');
    brandId = page.url().match(/brands\/([^/]+)/)[1];
    branchId = (await call('GET', `/brands/${brandId}/branches`))[0].id;
    menuUrl = (await call('GET', `/branches/${branchId}/qr`))[0].url;
    const catalog = await call('GET', `/brands/${brandId}/catalog`);
    const placed = new Set(catalog.categories.flatMap((c) => c.productIds));
    dish = catalog.products.find((p) => !p.optionGroups.length && p.price !== null && placed.has(p.id)).name.en;
    await page.locator(`table.table tbody tr:has(.bilingual span:text-is("${dish}"))`).first().locator('button:has-text("Sizes and extras")').click();
    await dialog().waitFor();
  });

  await step('adds a required choice of two sides and up to 3 extras', async () => {
    await page.click('button:has-text("+ Add a choice")');
    const g = dialog().locator('fieldset.option-group').nth(0);
    await g.locator('input').nth(0).fill('Sides');
    await g.locator('input').nth(1).fill('أطباق جانبية');
    const opts = [['Rice', 'رز', '0'], ['Salad', 'سلطة', '0'], ['Fries', 'بطاطس', '15']];
    for (let i = 0; i < opts.length; i++) {
      if (i) await g.locator('button:has-text("+ Add option")').click();
      await g.getByLabel(`Sides option ${i + 1} name`).fill(opts[i][0]);
      await g.getByLabel(`Sides option ${i + 1} Arabic name`).fill(opts[i][1]);
      await g.getByLabel(`Sides option ${i + 1} price`).fill(opts[i][2]);
    }
    await page.click('button:has-text("+ Add extras")');
    const x = dialog().locator('fieldset.option-group').nth(1);
    await x.getByLabel('Extras option 1 name').fill('Tahini');
    await x.getByLabel('Extras option 1 Arabic name').fill('طحينة');
    await x.getByLabel('Extras option 1 price').fill('10');
    await x.getByLabel('Maximum for Extras').fill('3');
  });

  await step('impossible limits are refused with a clear message', async () => {
    const g = dialog().locator('fieldset.option-group').nth(0);
    await g.getByLabel('Minimum for Sides').fill('3');
    await g.getByLabel('Maximum for Sides').fill('2');
    await page.click('form.dialog button:has-text("Save to draft")');
    await page.waitForSelector('form.dialog .notice-error >> text=the minimum (3) is more than the maximum (2)');
    await page.screenshot({ path: `${shots}/01-limits-refused.png` });
  });

  await step('saves with exactly two sides', async () => {
    await dialog().getByLabel('Minimum for Sides').fill('2');
    await dialog().screenshot({ path: `${shots}/02-editor.png` });
    await page.click('form.dialog button:has-text("Save to draft")');
    await page.waitForSelector('.notice-success >> text=Saved sizes and extras');
    const p = (await call('GET', `/brands/${brandId}/catalog`)).products.find((x) => x.name.en === dish);
    const got = p.optionGroups.map((g) => `${g.kind}:${g.min ?? ''}-${g.max ?? ''}:${g.options.length}`).join(',');
    if (got !== 'choice:2-2:3,extra:-3:1') throw new Error(got);
  });

  await step('the branch marks Fries sold out, live at once', async () => {
    await page.click('nav >> text=Dishes, prices and sold out');
    await page.fill('input[type=search]', dish);
    const row = page.locator(`.dish-row:has(.bilingual span:text-is("${dish}"))`).first();
    await row.locator('button:has-text("Sizes and extras")').click();
    await row.locator('.option-state:has-text("Fries") button:has-text("Sold out")').click();
    await page.waitForSelector('.notice-success >> text=Guests see it now');
    await page.waitForSelector('.dish-row >> text=1 option sold out or hidden');
    await page.screenshot({ path: `${shots}/03-branch-option-sold-out.png` });
    await call('POST', `/branches/${branchId}/publish`);
  });

  await step('guests see the limits and must choose two sides before adding', async () => {
    const g = await ctx.newPage();
    await g.setViewportSize({ width: 390, height: 844 });
    await g.goto(`${menuUrl}?lang=en`);
    const row = g.locator(`.dish:has(h3:text-is("${dish}"))`).first();
    // The + opens the dish instead of adding, because sides must be chosen.
    await row.locator('.qadd').click();
    await g.waitForSelector('.sheet .group h4 >> text=Choose 2 · Required');
    await g.waitForSelector('.sheet .group h4 >> text=Choose up to 3');
    if (!(await g.locator('#add').isDisabled())) throw new Error('add enabled without sides');
    if (!(await g.locator('.opt:has-text("Fries")').isDisabled())) throw new Error('sold-out fries can be picked');
    await g.waitForSelector('.sheet >> text=Choose 2 more: Sides');
    await g.waitForTimeout(400);
    await g.screenshot({ path: `${shots}/04-guest-required.png` });
    await g.click('.opt:has-text("Rice")');
    await g.click('.opt:has-text("Salad")');
    await g.click('.opt:has-text("Tahini")');
    if (await g.locator('#add').isDisabled()) throw new Error('add still disabled');
    await g.screenshot({ path: `${shots}/05-guest-chosen.png` });
    await g.click('#add');
    await g.waitForSelector('.scrim', { state: 'hidden' }).catch(() => {});
    await g.waitForTimeout(800);
    await g.click('#orderbtn');
    await g.waitForSelector('.line .det >> text=Rice · Salad · Tahini');
    await g.screenshot({ path: `${shots}/06-guest-order.png` });
    await g.goto(`${menuUrl}?lang=ar`);
    await g.locator(`.dish:has(h3:text-is("${(await call('GET', `/brands/${brandId}/catalog`)).products.find((x) => x.name.en === dish).name.ar || dish}"))`).first().click();
    await g.waitForSelector('.sheet .group h4 >> text=اختر 2 · مطلوب');
    await g.waitForTimeout(400);
    await g.screenshot({ path: `${shots}/07-guest-ar.png` });
    await g.close();
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
