// Browser walk-through of the guest menu on a phone. Needs Playwright (not a project dependency):
// run `npm run seed`, then `npm run guest`, then `node scripts/guest-e2e.cjs <qr token>`.
const { chromium, devices } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const token = process.argv[2];
if (!token) throw new Error('Pass a QR token from `npm run seed`.');
const URL_ = `http://127.0.0.1:8787/m/${token}`;
const shots = process.env.SHOTS ?? '.data/guest-e2e';
fs.mkdirSync(shots, { recursive: true });
const errors = [];
const failures = [];
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// How far the banner pill's centre sits from dot i's centre.
const pillOff = (page, i) => page.evaluate((i) => {
  const c = (el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; };
  return Math.abs(c(document.querySelector('#dots .pill')) - c(document.querySelectorAll('#dots span')[i]));
}, i);

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'ar-EG' });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  // Offline reloads and the font host (unreachable in some sandboxes) log network errors; ignore those.
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));

  const t0 = Date.now();
  await page.goto(URL_, { waitUntil: 'domcontentloaded' });
  check(await page.locator('html[dir=rtl]').count() === 1, 'opens in Arabic, right to left');
  console.log(`     first paint in ${Date.now() - t0} ms (local)`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller || new Promise((r) => setTimeout(r, 1500)));
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${shots}/01-ar-top.png` });

  // The header keeps its layout in Arabic: wordmark left, language toggle right.
  const wm = await page.locator('.wordmark').boundingBox();
  const lg = await page.locator('#lang').boundingBox();
  check(wm.x < lg.x, 'header is not mirrored in Arabic');
  const thumb = await page.locator('.lang .thumb').boundingBox();
  const arOpt = await page.locator('.lang > .lopt[data-l=ar]').boundingBox();
  check(Math.abs(thumb.x - arOpt.x) < 2, 'toggle highlight sits on عربي from the first frame');

  // Banners: three slides, the pill on the first dot, gliding to the dot of the slide in view.
  check(await page.locator('#track .promo').count() === 3 && await page.locator('#dots span').count() === 3, 'three banners with three dots');
  check(await pillOff(page, 0) < 1.5, 'banner pill starts on the first dot');
  await page.locator('#track').evaluate((tr) => tr.scrollTo({ left: -(tr.clientWidth + 10) }));
  await wait(700);
  check(await pillOff(page, 1) < 1.5, 'banner pill glides to the second dot');
  const goCat = await page.locator('#track .promo').nth(1).getAttribute('data-go-cat');
  await page.locator('#track .promo').nth(1).click();
  await wait(1200);
  const goTop = await page.locator(`[id="${goCat}"]`).evaluate((el) => el.getBoundingClientRect().top);
  check(goTop > 60 && goTop < 200, 'tapping a banner opens its section');
  await page.evaluate(() => scrollTo(0, 0));
  await wait(300);

  // Category bar follows the section nearest the top.
  const third = await page.locator('#main .cat').nth(3).getAttribute('id');
  await page.locator(`#${third}`).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 120));
  await wait(400);
  check(await page.locator(`.chip[data-cat="${third}"][aria-current=true]`).count() === 1, 'category bar highlights the section at the top');
  await page.screenshot({ path: `${shots}/02-ar-scrolled.png` });

  // Tapping a chip jumps to its section.
  const chip5 = page.locator('.chip').nth(5);
  const cat5 = await chip5.getAttribute('data-cat');
  await chip5.click();
  await wait(1200);
  const top5 = await page.locator(`#${cat5}`).evaluate((el) => el.getBoundingClientRect().top);
  check(top5 > 60 && top5 < 200, 'tapping a category scrolls to it');

  // A dish with sizes: pick one, add two.
  const sized = page.locator('.dish:has(.from)').first();
  await sized.scrollIntoViewIfNeeded();
  await sized.click();
  await page.waitForSelector('.sheet .opt');
  await wait(300);
  await page.locator('.sheet .opt').last().click();
  await page.locator('.sheet [data-q="1"]').click();
  check(await page.locator('.sheet textarea').count() === 0, 'dish page has no preferences box');
  check(!/waiter|النادل/i.test(await page.locator('.sheet').innerText()), 'dish page has no waiter line');
  await page.screenshot({ path: `${shots}/03-ar-dish.png` });
  await page.click('#add');
  await wait(900);
  check((await page.locator('#orderbtn .badge').textContent()) === '2', 'Order badge counts 2 after adding');
  check(await page.locator('.saved-mark').count() >= 1, 'dish photo shows how many are in the Order');

  // A plain dish.
  const plain = page.locator('.dish:not(.is-sold):not(:has(.from))').nth(2);
  await plain.click();
  await page.waitForSelector('#add');
  await wait(300);
  await page.click('#add');
  await wait(900);
  check((await page.locator('#orderbtn .badge').textContent()) === '3', 'Order badge counts 3');

  // Quick add: the + on a row adds it without opening the dish.
  const qa = page.locator('.dish:not(.is-sold):not(:has(.from)) .qadd').nth(4);
  await qa.scrollIntoViewIfNeeded();
  await qa.click();
  await wait(300);
  check(await page.locator('.sheet').count() === 0, 'quick add does not open the dish');
  check((await page.locator('#orderbtn .badge').textContent()) === '4', 'quick add raises the count to 4');
  check(await page.locator('.dish.is-sold .qadd').count() === 0, 'sold-out dishes have no quick add');
  const qaDish = page.locator('.dish:not(.is-sold):not(:has(.from))').nth(4);
  check(await qaDish.locator('.qrm:visible').count() === 1, 'a − appears beside Add once the dish is in the Order');
  await qa.click();
  await wait(450);
  const qaMark = page.locator('.dish:not(.is-sold):not(:has(.from))').nth(4).locator('.saved-mark');
  check((await qaMark.textContent()) === '2', 'dish photo counts 2 after two quick adds');
  const qaRight = await qa.evaluate((b) => { const r = b.getBoundingClientRect(), p = b.closest('.dish-text').querySelector('p').getBoundingClientRect(); return document.dir === 'rtl' ? Math.abs(r.left - p.left) : Math.abs(r.right - p.right); });
  await qaDish.locator('.qrm').click();
  await wait(450);
  check((await qaMark.textContent()) === '1' && (await page.locator('#orderbtn .badge').textContent()) === '4', '− takes one off');
  await qa.click();
  await wait(450);
  check(qaRight < 1.5, `+ Add lines up with the description edge (${qaRight.toFixed(1)}px)`);
  await page.screenshot({ path: `${shots}/03b-quick-add.png` });

  // Order sheet rises under the bar.
  await page.click('#orderbtn');
  await wait(1600);
  check(await page.locator('.scrim.under .check .line').count() === 3, 'Order shows three lines');
  check((await page.locator('#orderbtn .badge').textContent()) === '5', 'Order holds five dishes');
  check(await page.locator('.scrim.under .sheet').evaluate((el) => getComputedStyle(el).scrollbarWidth) === 'none', 'Order sheet hides its scrollbar');
  check(await page.locator('.line .rm svg').count() === 3, 'Remove is a button with an icon');
  check(await page.locator('#orderbtn.small').count() === 1, 'Order button shrinks while open');
  const text = await page.locator('.sheet').innerText();
  check(!/checkout|pay|cart|دفع|سلة/i.test(text), 'Order has no cart, checkout or payment wording');
  await page.screenshot({ path: `${shots}/04-ar-order.png` });
  // Show the waiter: the order full screen in big text, closed with Done or Escape.
  await page.click('[data-waiter]');
  await wait(300);
  check(await page.locator('.waiter li').count() === 3, 'waiter view lists the three dishes');
  check(await page.locator('.waiter li strong').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize)) >= 26, 'waiter view uses big text');
  await page.screenshot({ path: `${shots}/04a-ar-waiter.png` });
  await page.keyboard.press('Escape');
  check(await page.locator('.waiter').count() === 0 && await page.locator('#scrim[hidden]').count() === 0, 'Escape closes the waiter view and keeps the Order open');
  await page.locator('.line [data-d="1"]').first().click();
  check((await page.locator('#orderbtn .badge').count()) === 1, 'quantity change keeps the badge');
  // Remove slides one dish off in place.
  await page.locator('.line .rm').last().click();
  await wait(250);
  await page.screenshot({ path: `${shots}/04b-removing.png` });
  await wait(600);
  check(await page.locator('.check .line').count() === 2, 'Remove takes one dish off');
  await page.click('#orderbtn');
  await wait(1600);
  check(await page.locator('#scrim[hidden]').count() === 1, 'Order sheet closes');

  // Survives a refresh.
  await page.reload({ waitUntil: 'networkidle' });
  await wait(500);
  check((await page.locator('#orderbtn .badge').textContent()) === '4', 'Order survives a refresh');

  // Language switch, animated in place.
  await page.click('#lang');
  await wait(700);
  await page.screenshot({ path: `${shots}/05-switching.png` });
  await wait(1300);
  check(await page.locator('html[dir=ltr][lang=en]').count() === 1, 'switches to English in place');
  check(await pillOff(page, 0) < 1.5, 'banner pill lands on the first dot after the switch');
  check((await page.locator('#track .promo .headline').first().innerText()).startsWith('Fresh juices'), 'banners switch to English');
  check((await page.locator('#q').getAttribute('placeholder')).startsWith('Search'), 'search placeholder is English');
  const wm2 = await page.locator('.wordmark').boundingBox();
  check(Math.abs(wm2.x - wm.x) < 2, 'header stays put through the switch');
  await page.screenshot({ path: `${shots}/06-en-top.png` });
  await page.click('#orderbtn');
  await wait(1600);
  check((await page.locator('.sheet h2').innerText()).includes('Order'), 'Order sheet in English');
  await page.screenshot({ path: `${shots}/07-en-order.png` });
  await page.click('#orderbtn');
  await wait(1600);

  // A refresh keeps the chosen language.
  await page.reload({ waitUntil: 'networkidle' });
  check(await page.locator('html[lang=en]').count() === 1, 'chosen language survives a refresh');

  // Search, including a dish that is hidden in this branch.
  await page.fill('#q', 'kofta');
  await wait(300);
  const shown = await page.locator('.dish:visible').count();
  check(shown > 0 && shown < 40, `search narrows the menu (${shown} rows)`);
  await page.screenshot({ path: `${shots}/08-en-search.png` });
  await page.fill('#q', 'zzzz');
  await wait(200);
  check(await page.locator('#empty:visible').count() === 1, 'no-results message shows');
  await page.fill('#q', '');

  // Dropped connection: the page and the Order still come back.
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  await wait(1200);
  check(await page.locator('#orderbtn').count() === 1, 'menu reloads offline from the saved copy');
  check((await page.locator('#orderbtn .badge').textContent().catch(() => '')) === '4', 'Order survives a dropped connection');
  check(await page.locator('.offline').count() === 1, 'offline note shows');
  await page.click('#orderbtn');
  await wait(1600);
  check(await page.locator('.check .line').count() === 2, 'Order opens offline');
  await page.screenshot({ path: `${shots}/09-offline-order.png` });
  await context.setOffline(false);

  // Clear order: the button grows into a confirm box, then the dishes slide off the check.
  await page.click('[data-clear]');
  await wait(700);
  check(await page.locator('.confirm [data-yes]').count() === 1, 'Clear order asks to confirm');
  await page.screenshot({ path: `${shots}/09b-clear-confirm.png` });
  await page.click('[data-yes]');
  await wait(1500);
  check(await page.locator('.scrim.under .check .empty').count() === 1 && await page.locator('#orderbtn .badge').count() === 0, 'Clear order empties the Order');
  check((await page.locator('.check .est strong').textContent()).includes('0') && await page.locator('.check .est').count() === 1, 'empty receipt keeps its estimate at 0');
  await page.screenshot({ path: `${shots}/09c-empty-order.png` });
  await page.click('#orderbtn');
  await wait(1600);

  // Dark mode.
  const dark = await browser.newContext({ ...devices['iPhone 13'], colorScheme: 'dark', locale: 'ar-EG' });
  const dp = await dark.newPage();
  await dp.goto(URL_, { waitUntil: 'networkidle' });
  await dp.screenshot({ path: `${shots}/10-dark.png` });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await browser.close();
  if (failures.length || errors.length) process.exitCode = 1;
})();
