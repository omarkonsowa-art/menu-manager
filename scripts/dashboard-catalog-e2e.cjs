// Browser walk-through of editing the master catalog: a new section, a new bilingual dish placed in
// two sections with SKU and POS references, reordering, taking a dish out of a section, archiving
// and restoring, and checking the guest menu after each publish. Needs Playwright (not a project
// dependency) and a freshly seeded local stack: `npm run seed`, `npm run dev`, `npm run dashboard`,
// then `node scripts/dashboard-catalog-e2e.cjs`.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = 'http://localhost:5173';
const shots = process.env.SHOTS ?? '.data/e2e-catalog';
fs.mkdirSync(shots, { recursive: true });
const errors = [];

(async () => {
  const b = await chromium.launch();
  let failed = 0;
  let page;
  const step = async (name, fn) => {
    try { await fn(); console.log('ok  ', name); } catch (e) {
      failed++;
      console.log('FAIL', name, e.message.split('\n')[0]);
      await page.screenshot({ path: `${shots}/failed-${failed}.png` }).catch(() => {});
    }
  };
  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::/.test(m.text()) && errors.push('console: ' + m.text()));
  await page.goto(`${BASE}/sign-in`);
  await page.fill('input[type=email]', 'owner1@local.test');
  await page.fill('input[type=password]', 'local-test-password');
  await page.click('button.primary');
  await page.waitForSelector('nav');

  const apiGet = async (path) => (await page.request.get(`${BASE}/api${path}`)).json();
  const [brand] = await apiGet('/brands');
  const branchA = (await apiGet(`/brands/${brand.id}/branches`)).find((x) => x.slug === 'test-a');
  const menuUrl = (await apiGet(`/branches/${branchA.id}/qr`)).find((q) => q.active).url;
  const publish = async () => {
    const res = await page.request.post(`${BASE}/api/branches/${branchA.id}/publish`);
    if (!res.ok()) throw new Error(`publish failed: ${await res.text()}`);
  };
  const guestPage = async () => (await fetch(menuUrl)).text();
  const dialog = page.locator('.dialog');
  const sectionCard = (name) => page.locator(`section.card:has(.section-head h2:has-text("${name}"))`);
  const ok = (text) => page.waitForSelector(`.notice-success >> text=${text}`);
  let firstSection;

  await step('opens the catalog with the editing buttons', async () => {
    await page.click('nav >> text=Catalog and master prices');
    await page.waitForSelector('button:has-text("New dish")');
    firstSection = (await page.locator('.section-head h2 .bilingual span').first().innerText()).trim();
  });

  await step('adds a section with English and Arabic names', async () => {
    await page.click('button:has-text("New section")');
    await dialog.locator('label:has-text("Name (English)") input').fill('Bestsellers');
    await dialog.locator('input[dir=rtl]').fill('الأكثر مبيعاً');
    await dialog.locator('button.primary').click();
    await ok('Added the section');
  });

  await step('adds a bilingual dish in two sections with SKU and POS references', async () => {
    await page.click('button:has-text("New dish")');
    await dialog.locator('label:has-text("Name (English)") input').fill('Filetto Royale');
    await dialog.locator('label:has-text("الاسم") input').fill('فيليتو');
    await dialog.locator('label:has-text("Description (English)") textarea').fill('Grilled beef fillet');
    await dialog.locator('label:has-text("الوصف") textarea').fill('فيليه لحم مشوي');
    await dialog.locator('label:has-text("Master price") input').fill('140');
    await dialog.locator('label:has-text("SKU") input').fill('FIL-001');
    await dialog.locator('label:has-text("POS reference") input').fill('POS-77');
    await dialog.locator('.check-list label:has-text("Bestsellers") input').check();
    await dialog.locator(`.check-list label:has-text("${firstSection}") input`).check();
    await page.screenshot({ path: `${shots}/01-new-dish.png` });
    await dialog.locator('button.primary').click();
    await ok('Added "Filetto Royale"');
    await sectionCard('Bestsellers').locator('tr:has-text("Filetto Royale")').waitFor();
    await sectionCard(firstSection).locator(`tr:has-text("Filetto Royale") >> text=Also in Bestsellers`).waitFor();
  });

  await step('moves the dish up in its section', async () => {
    const card = sectionCard(firstSection);
    await card.locator('button[aria-label="Move Filetto Royale up"]').click();
    await ok('Moved "Filetto Royale" up');
    const rows = await card.locator('tbody tr').allInnerTexts();
    if (!rows.at(-2).includes('Filetto Royale')) throw new Error('Filetto Royale is not second to last');
  });

  await step('puts the new section first', async () => {
    await page.click('button:has-text("Arrange sections")');
    const up = dialog.locator('button[aria-label="Move Bestsellers up"]');
    while (await up.isEnabled()) await up.click();
    await page.screenshot({ path: `${shots}/02-arrange-sections.png` });
    await dialog.locator('button.primary').click();
    await ok('Saved the section order');
    const first = await page.locator('.section-head h2').first().innerText();
    if (!first.includes('Bestsellers')) throw new Error(`first section is ${first}`);
    await page.screenshot({ path: `${shots}/03-catalog.png`, fullPage: true });
  });

  await step('the published guest menu shows the dish in both sections, without SKU or POS references', async () => {
    await publish();
    const html = await guestPage();
    const id = (await apiGet(`/brands/${brand.id}/catalog`)).products.find((p) => p.name.en === 'Filetto Royale').id;
    if ((html.match(new RegExp(`data-product-id="${id}"`, 'g')) ?? []).length < 2) throw new Error('dish not in two sections');
    if (/FIL-001|POS-77/.test(html)) throw new Error('internal reference on the guest page');
    const guest = await b.newPage();
    await guest.goto(menuUrl);
    await guest.screenshot({ path: `${shots}/04-guest.png` });
    await guest.close();
  });

  await step('takes the dish out of one section only', async () => {
    await sectionCard(firstSection).locator('button[aria-label^="Take Filetto Royale out"]').click();
    await ok('Took "Filetto Royale" out of');
    if (await sectionCard(firstSection).locator('tr:has-text("Filetto Royale")').count()) throw new Error('still in the section');
    await sectionCard('Bestsellers').locator('tr:has-text("Filetto Royale")').waitFor();
  });

  await step('archives the dish, then restores it from Archived', async () => {
    await page.click('button[aria-label="Archive Filetto Royale"]');
    await ok('Archived "Filetto Royale"');
    await page.locator('section[aria-label="Archived"] tr:has-text("Filetto Royale")').waitFor();
    await page.screenshot({ path: `${shots}/05-archived.png`, fullPage: true });
    await publish();
    if ((await guestPage()).includes('Filetto Royale')) throw new Error('archived dish still on the guest menu');
    await page.click('section[aria-label="Archived"] tr:has-text("Filetto Royale") >> button:has-text("Restore")');
    await ok('Restored "Filetto Royale"');
    await sectionCard('Bestsellers').locator('tr:has-text("Filetto Royale")').waitFor();
  });

  await step('renames and archives a section, then restores it', async () => {
    await sectionCard('Bestsellers').locator('button:has-text("Rename")').click();
    await dialog.locator('label:has-text("Name (English)") input').fill('Best sellers');
    await dialog.locator('button.primary').click();
    await ok('Renamed the section');
    await sectionCard('Best sellers').locator('button:has-text("Archive section")').click();
    await ok('Archived the section');
    await page.locator('section[aria-label="Dishes in no section"] tr:has-text("Filetto Royale")').waitFor();
    await page.click('section[aria-label="Archived"] tr:has-text("Best sellers") >> button:has-text("Restore")');
    await ok('Restored "Best sellers"');
    await sectionCard('Best sellers').locator('tr:has-text("Filetto Royale")').waitFor();
  });

  await step('edits the SKU from the dish dialog', async () => {
    await sectionCard('Best sellers').locator('tr:has-text("Filetto Royale") >> button:has-text("Edit")').click();
    const sku = dialog.locator('label:has-text("SKU") input');
    if ((await sku.inputValue()) !== 'FIL-001') throw new Error('SKU not loaded');
    await sku.fill('FIL-002');
    await page.screenshot({ path: `${shots}/06-edit-dish.png` });
    await dialog.locator('button.primary').click();
    await ok('Saved "Filetto Royale"');
    await publish();
    if (/FIL-00/.test(await guestPage())) throw new Error('SKU on the guest page');
  });

  await step('works at phone width', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${shots}/07-phone.png`, fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) throw new Error(`page scrolls sideways by ${overflow}px at phone width`);
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
