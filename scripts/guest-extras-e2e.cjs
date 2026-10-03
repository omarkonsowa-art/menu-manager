// Browser walk-through of the guest menu extras: switching search and the Order list off in the
// Design page, a branch's guest contact and the "nothing available right now" note, the brand QR
// code with its branch picker, and favorites on the guest menu.
// Needs Playwright (not a project dependency) and a freshly seeded local stack:
// `npm run seed`, `npm run dev`, `npm run dashboard`, then `node scripts/guest-extras-e2e.cjs`.
// BASE and GUEST point it at a stack on other ports.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = process.env.BASE ?? 'http://localhost:5173';
const GUEST = process.env.GUEST ?? 'http://localhost:8787';
const shots = process.env.SHOTS ?? '.data/e2e-guest-extras';
fs.mkdirSync(shots, { recursive: true });
const errors = [];

(async () => {
  const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  const phone = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-US' });
  const guest = await phone.newPage();
  for (const p of [page, guest]) {
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::/.test(m.text()) && errors.push('console: ' + m.text()));
  }
  page.on('dialog', (d) => d.accept());
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };
  const call = (method, path, body) => page.evaluate(async ([m, p, bd]) => {
    const r = await fetch(`/api${p}`, { method: m, headers: bd ? { 'content-type': 'application/json' } : {}, body: bd ? JSON.stringify(bd) : undefined });
    return r.json();
  }, [method, path, body]);
  let brandId, branches, menuA, menuB;
  const guestPath = (url) => GUEST + new URL(url).pathname;

  await step('owner signs in', async () => {
    await page.goto(`${BASE}/sign-in`);
    await page.fill('input[type=email]', 'owner1@local.test');
    await page.fill('input[type=password]', 'local-test-password');
    await page.click('button.primary');
    await page.waitForSelector('nav');
    brandId = (await call('GET', '/brands'))[0].id;
    branches = await call('GET', `/brands/${brandId}/branches`);
    menuA = (await call('GET', `/branches/${branches[0].id}/qr`)).find((q) => q.table === null).url;
    menuB = (await call('GET', `/branches/${branches[1].id}/qr`)).find((q) => q.table === null).url;
  });

  await step('the guest menu has search, the Order button and hearts by default', async () => {
    await guest.goto(guestPath(menuA) + '?lang=en');
    await guest.waitForSelector('.search', { state: 'visible' });
    await guest.waitForSelector('#orderbtn', { state: 'visible' });
    await guest.waitForSelector('.dish .fav', { state: 'visible' });
  });

  await step('favorites: a heart, the Favorites chip and its note', async () => {
    const dishes = guest.locator('.dish');
    await dishes.nth(0).locator('.fav').click();
    await dishes.nth(3).locator('.fav').click();
    if (await guest.locator('#scrim').isVisible()) throw new Error('the heart opened the dish');
    await guest.waitForSelector('.favchip', { state: 'visible' });
    await guest.click('.favchip');
    await guest.waitForSelector('#favnote', { state: 'visible' });
    // A dish listed in two sections is one favorite (kept by product id), so count products.
    const shown = new Set(await guest.locator('.dish:visible').evaluateAll((ds) => ds.map((d) => d.dataset.productId))).size;
    if (shown !== 2) throw new Error(`expected 2 favorite dishes, saw ${shown}`);
    await guest.screenshot({ path: `${shots}/01-favorites.png` });
    await guest.reload();
    await guest.waitForSelector('.favchip', { state: 'visible' });
    if (new Set(await guest.locator('.dish.is-fav').evaluateAll((ds) => ds.map((d) => d.dataset.productId))).size !== 2) throw new Error('favorites were not kept on the phone');
    await guest.goto(guestPath(menuA) + '?lang=ar');
    await guest.click('.favchip');
    await guest.waitForSelector('#favnote', { state: 'visible' });
    await guest.screenshot({ path: `${shots}/02-favorites-ar.png` });
  });

  await step('the Design page switches search and the Order list off', async () => {
    await page.goto(`${BASE}/brands/${brandId}/design`);
    await page.waitForSelector('h2:has-text("Guest features")');
    await page.locator('label.check:has-text("Search") input').uncheck();
    await page.locator('label.check:has-text("Order list") input').uncheck();
    await page.locator('section.card:has(h2:has-text("Guest features"))').screenshot({ path: `${shots}/03-design-toggles.png` });
    await page.click('button:has-text("Save design")');
    await page.waitForSelector('.notice-success >> text=Saved to the draft');
    for (const box of await page.locator('section.release input[type=checkbox]').all()) await box.check();
    await page.click('button:has-text("Release design")');
    await page.waitForSelector('text=Released to 2 branches');
  });

  await step('guests then see no search and no Order button', async () => {
    await guest.goto(guestPath(menuA) + '?lang=en');
    await guest.waitForSelector('.dish');
    if (await guest.locator('.search').isVisible()) throw new Error('search still shows');
    if (await guest.locator('#orderbtn').isVisible()) throw new Error('Order button still shows');
    if (await guest.locator('.qadd').first().isVisible()) throw new Error('quick add still shows');
    await guest.locator('.dish h3').first().click();
    await guest.waitForSelector('.sheet');
    if (await guest.locator('#add').isVisible()) throw new Error('the dish sheet still offers Add to order');
    await guest.screenshot({ path: `${shots}/04-guest-no-search-no-order.png` });
    await guest.keyboard.press('Escape');
  });

  await step('switching them back on restores both', async () => {
    await page.reload();
    await page.waitForSelector('h2:has-text("Guest features")');
    await page.locator('label.check:has-text("Search") input').check();
    await page.locator('label.check:has-text("Order list") input').check();
    await page.click('button:has-text("Save design")');
    await page.waitForSelector('.notice-success >> text=Saved to the draft');
    for (const box of await page.locator('section.release input[type=checkbox]').all()) await box.check();
    await page.click('button:has-text("Release design")');
    await page.waitForSelector('text=Released to 2 branches');
    await guest.goto(guestPath(menuA) + '?lang=en');
    await guest.waitForSelector('.search', { state: 'visible' });
    await guest.waitForSelector('#orderbtn', { state: 'visible' });
  });

  await step('a branch gets a guest phone and WhatsApp on the Branches page', async () => {
    await page.goto(`${BASE}/brands/${brandId}/branches`);
    await page.locator(`tr:has-text("${branches[1].nameEn}") button:has-text("Edit contact")`).click();
    await page.fill('input[type=tel] >> nth=0', 'not a number');
    await page.click('form[aria-label="Guest contact"] button.primary');
    await page.waitForSelector('.notice-error >> text=phone must be a phone number');
    await page.fill('input[type=tel] >> nth=0', '+20 2 2345 6789');
    await page.fill('input[type=tel] >> nth=1', '+20 100 123 4567');
    await page.screenshot({ path: `${shots}/05-branch-contact.png` });
    await page.click('form[aria-label="Guest contact"] button.primary');
    await page.waitForSelector('text=Phone +20 2 2345 6789');
  });

  await step('with nothing available, guests see a branded note with the branch contact', async () => {
    const products = await call('GET', `/branches/${branches[1].id}/products`);
    await page.evaluate(async ([id, ids]) => {
      await Promise.all(ids.map((pid) => fetch(`/api/branches/${id}/products/${pid}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ availability: 'hidden' }) })));
    }, [branches[1].id, products.filter((p) => p.active !== false).map((p) => p.id)]);
    await call('POST', `/branches/${branches[1].id}/publish`);
    await guest.goto(guestPath(menuB) + '?lang=en');
    await guest.waitForSelector('#closed');
    if (await guest.locator('.nav').isVisible()) throw new Error('search bar shows over an empty menu');
    await guest.waitForSelector('a.cta[href="tel:+20223456789"]');
    await guest.waitForSelector('a.cta[href="https://wa.me/201001234567"]');
    await guest.screenshot({ path: `${shots}/06-nothing-available.png` });
    await guest.goto(guestPath(menuB) + '?lang=ar');
    await guest.waitForSelector('text=لا توجد أطباق متاحة الآن');
    await guest.screenshot({ path: `${shots}/07-nothing-available-ar.png` });
    // Back to a full menu for the rest of the walk.
    await page.evaluate(async ([id, ids]) => {
      await Promise.all(ids.map((pid) => fetch(`/api/branches/${id}/products/${pid}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ availability: 'available' }) })));
    }, [branches[1].id, products.filter((p) => p.active !== false).map((p) => p.id)]);
    await call('POST', `/branches/${branches[1].id}/publish`);
  });

  let pickerUrl;
  await step('the QR page switches on the brand QR code with a branch picker', async () => {
    await page.goto(`${BASE}/branches/${branches[0].id}/qr`);
    await page.waitForSelector('h2:has-text("Brand QR code with a branch picker")');
    await page.locator('label.check:has-text("Use a brand QR code") input').click();
    await page.waitForSelector('img[alt="Brand QR code"]');
    pickerUrl = await page.locator('section:has(h2:has-text("Brand QR code")) a.qr-url').textContent();
    await page.locator('section:has(h2:has-text("Brand QR code"))').screenshot({ path: `${shots}/08-brand-qr.png` });
  });

  await step('the brand code opens the picker; each branch opens its own menu', async () => {
    await guest.goto(guestPath(pickerUrl) + '?lang=en');
    await guest.waitForSelector('text=Choose your branch');
    if ((await guest.locator('a.pick').count()) !== 2) throw new Error('expected both branches');
    await guest.screenshot({ path: `${shots}/09-branch-picker.png` });
    await guest.goto(guestPath(pickerUrl) + '?lang=ar');
    await guest.waitForSelector('text=اختر الفرع');
    await guest.screenshot({ path: `${shots}/10-branch-picker-ar.png` });
    await guest.locator('a.pick').nth(1).click();
    await guest.waitForSelector('.dish');
    if (!guest.url().includes(new URL(menuB).pathname)) throw new Error('picker did not open the branch link: ' + guest.url());
  });

  await step('branch QR links still open their branch directly', async () => {
    const res = await guest.goto(guestPath(menuA));
    if (res.status() !== 200 || !guest.url().includes(new URL(menuA).pathname)) throw new Error('branch link was redirected');
  });

  await step('switched off, the brand link shows not found', async () => {
    await page.locator('label.check:has-text("Use a brand QR code") input').click();
    await page.waitForSelector('img[alt="Brand QR code"]', { state: 'detached' });
    const res = await guest.goto(guestPath(pickerUrl));
    if (res.status() !== 404) throw new Error('expected 404, got ' + res.status());
  });

  await b.close();
  if (errors.length) { console.log(errors.join('\n')); failed++; }
  console.log(failed ? `${failed} problem(s)` : 'all steps passed');
  process.exit(failed ? 1 : 0);
})();
