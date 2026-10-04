// Browser walk-through of dish photos: refusing a file that isn't a photo, uploading one (resized in
// the browser), choosing its focal point, publishing, seeing it on the guest menu, framing a studio
// photo to show the whole dish, and removing it.
// Needs Playwright (not a project dependency) and a freshly seeded local stack:
// `npm run seed`, `npm run dev`, `npm run dashboard`, then `node scripts/dashboard-photos-e2e.cjs`.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = process.env.BASE ?? 'http://localhost:5173';
const shots = process.env.SHOTS ?? '.data/e2e-photos';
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
  const call = (method, path, body) => page.evaluate(async ([m, p, bd]) => {
    const r = await fetch(`/api${p}`, { method: m, headers: bd ? { 'content-type': 'application/json' } : {}, body: bd ? JSON.stringify(bd) : undefined });
    return r.json();
  }, [method, path, body]);
  let brandId, branchId, dish, menuUrl;

  // A studio shot: a small plate on a plain white background, as most menu photos are.
  const studio = async () => Buffer.from(await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 2400; c.height = 1600;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 2400, 1600);
    g.fillStyle = '#c9c4bd'; g.beginPath(); g.ellipse(1300, 900, 520, 360, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#9a4a1f'; g.beginPath(); g.ellipse(1300, 880, 360, 230, 0, 0, Math.PI * 2); g.fill();
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  }));

  // A real 2400×1600 JPEG drawn in the browser: a plate on a table, off-centre so the focal point matters.
  const photo = async () => Buffer.from(await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 2400; c.height = 1600;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, 2400, 1600);
    bg.addColorStop(0, '#6b3e26'); bg.addColorStop(1, '#2b1a12');
    g.fillStyle = bg; g.fillRect(0, 0, 2400, 1600);
    g.fillStyle = '#f4efe6'; g.beginPath(); g.arc(1700, 800, 560, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#c0632b'; g.beginPath(); g.ellipse(1700, 800, 380, 240, -0.4, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#5c8a3a'; for (let i = 0; i < 14; i++) { g.beginPath(); g.arc(1500 + (i * 37) % 400, 640 + (i * 53) % 320, 26, 0, Math.PI * 2); g.fill(); }
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  }));

  await step('owner signs in and opens a dish in the catalog', async () => {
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
    dish = (await page.locator('table.table tbody tr').first().locator('.bilingual span').first().textContent()).trim();
    await page.locator('table.table tbody tr').first().locator('button:has-text("Edit")').click();
    await page.waitForSelector('[data-testid=dish-photo] >> text=No photo yet');
  });

  await step('a text file named .jpg is refused', async () => {
    await page.setInputFiles('[data-testid=dish-photo] input[type=file]', { name: 'dish.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('<svg onload=alert(1)>') });
    await page.waitForSelector('.notice-error >> text=Choose a JPG, PNG or WebP photo');
  });

  await step('uploads a photo, resized to 320, 640 and 1280 px in the browser', async () => {
    await page.setInputFiles('[data-testid=dish-photo] input[type=file]', { name: 'plate.jpg', mimeType: 'image/jpeg', buffer: await photo() });
    await page.waitForSelector('.notice-success >> text=Photo saved');
    await page.waitForSelector('[data-testid=dish-photo] >> text=1280×853');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=dish-photo] img')].every((i) => i.complete && i.naturalWidth > 0));
    if (!(await page.isVisible('[data-testid=dish-photo] >> text=320, 640, 1280 px'))) throw new Error('widths not shown');
    await page.screenshot({ path: `${shots}/01-uploaded.png` });
  });

  await step('chooses the focal point on the plate', async () => {
    const img = page.locator('[data-testid=dish-photo] img').first();
    const box = await img.boundingBox();
    await page.mouse.click(box.x + box.width * 0.71, box.y + box.height * 0.5);
    await page.click('button:has-text("Save framing")');
    await page.waitForSelector('.notice-success >> text=Framing saved');
    const p = (await call('GET', `/brands/${brandId}/catalog`)).products.find((x) => x.name.en === dish).photo;
    if (Math.abs(p.focal.x - 71) > 2 || Math.abs(p.focal.y - 50) > 2) throw new Error(JSON.stringify(p.focal));
    await page.screenshot({ path: `${shots}/02-focal-point.png` });
  });

  await step('after publishing, guests see the photo with sizes and dimensions', async () => {
    await call('POST', `/branches/${branchId}/publish`);
    const g = await ctx.newPage();
    await g.setViewportSize({ width: 390, height: 844 });
    await g.goto(`${menuUrl}?lang=en`);
    const img = g.locator('.dish .tile img').first();
    await img.waitFor();
    for (const a of ['srcset', 'sizes', 'width', 'height']) if (!(await img.getAttribute(a))) throw new Error(`no ${a}`);
    if (!/object-position:\s*7\d% 5\d%/.test((await img.getAttribute('style')) ?? '')) throw new Error('no focal point');
    await g.waitForFunction(() => { const i = document.querySelector('.dish .tile img'); return i.complete && i.naturalWidth > 0; });
    const res = await g.request.get(new URL(await img.getAttribute('src'), menuUrl).toString());
    if (!/immutable/.test(res.headers()['cache-control'] ?? '')) throw new Error(res.headers()['cache-control']);
    await g.screenshot({ path: `${shots}/03-guest-menu.png` });
    await g.locator('.dish:has(.tile img)').first().click();
    await g.waitForSelector('.hero-tile img');
    await g.waitForTimeout(400);
    await g.screenshot({ path: `${shots}/04-guest-dish.png` });
    await g.goto(`${menuUrl}?lang=ar`);
    await g.locator('.dish .tile img').first().waitFor();
    await g.screenshot({ path: `${shots}/05-guest-menu-ar.png` });
    await g.close();
  });

  await step('a missing photo leaves the drawn tile and the menu loads', async () => {
    const g = await ctx.newPage();
    await g.setViewportSize({ width: 390, height: 844 });
    await g.route('**/media/**', (r) => r.abort());
    await g.goto(`${menuUrl}?lang=en`);
    await g.waitForSelector('.dish h3');
    if (!(await g.locator('.dish .tile').first().locator('svg').count())) throw new Error('no glyph under the photo');
    await g.screenshot({ path: `${shots}/06-photo-blocked.png` });
    await g.close();
  });

  await step('frames a studio photo to show the whole dish, and lets staff zoom it', async () => {
    await page.setInputFiles('[data-testid=dish-photo] input[type=file]', { name: 'studio.jpg', mimeType: 'image/jpeg', buffer: await studio() });
    await page.waitForSelector('.notice-success >> text=framed to show the whole dish');
    await page.waitForSelector('[data-testid=frame-box]');
    let p = (await call('GET', `/brands/${brandId}/catalog`)).products.find((x) => x.name.en === dish).photo;
    if (!p.frame || p.bg !== '#ffffff' || p.frame.x < 25 || p.frame.x > 32 || p.frame.w > 50) throw new Error(JSON.stringify(p));
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=dish-photo] img')].every((i) => i.complete && i.naturalWidth > 0));
    await page.screenshot({ path: `${shots}/08-framed.png` });
    await page.click('button:has-text("Zoom out")');
    await page.click('button:has-text("Save framing")');
    await page.waitForSelector('.notice-success >> text=Framing saved');
    const before = p.frame;
    p = (await call('GET', `/brands/${brandId}/catalog`)).products.find((x) => x.name.en === dish).photo;
    if (!(p.frame.w > before.w)) throw new Error(JSON.stringify([before, p.frame]));
    await call('POST', `/branches/${branchId}/publish`);
    const g = await ctx.newPage();
    await g.setViewportSize({ width: 390, height: 844 });
    await g.goto(`${menuUrl}?lang=en`);
    const img = g.locator('.dish .tile img').first();
    await img.waitFor();
    if ((await img.getAttribute('class')) !== 'fr' || !/--pbg:#ffffff/.test(await img.getAttribute('style'))) throw new Error('not framed');
    await g.waitForFunction(() => { const i = document.querySelector('.dish .tile img'); return i.complete && i.naturalWidth > 0; });
    await g.screenshot({ path: `${shots}/09-guest-framed.png` });
    await g.close();
  });

  await step('removes the photo', async () => {
    await page.click('[data-testid=dish-photo] button:has-text("Remove photo")');
    await page.waitForSelector('.notice-success >> text=Photo removed');
    await page.waitForSelector('[data-testid=dish-photo] >> text=No photo yet');
    const p = (await call('GET', `/brands/${brandId}/catalog`)).products.find((x) => x.name.en === dish);
    if (p.photo || p.imageUrl) throw new Error('still has a photo');
    await page.screenshot({ path: `${shots}/07-removed.png` });
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
