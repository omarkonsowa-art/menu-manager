// Phone audit of the dashboard: opens every page at a phone width and reports anything wider
// than the screen and tap targets under 44 px. Needs the local stack (see dashboard-e2e.cjs).
// Usage: node scripts/dashboard-phone-audit.cjs [width] [lang en|ar] [scheme light|dark]
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright-core');
const fs = require('fs');
const BASE = 'http://localhost:5173';
const width = Number(process.argv[2] ?? 390);
const lang = process.argv[3] ?? 'en';
const scheme = process.argv[4] ?? 'light';
const shots = process.env.SHOTS ?? `.data/phone/${width}-${lang}-${scheme}`;
fs.mkdirSync(shots, { recursive: true });
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
  const ctx = await b.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme });
  await ctx.addInitScript((l) => localStorage.setItem('menu-manager:lang', l), lang);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/sign-in`);
  await page.fill('input[type=email]', 'owner1@local.test');
  await page.fill('input[type=password]', 'local-test-password');
  await page.click('button.primary');
  await page.waitForSelector('.topbar');
  await page.waitForTimeout(800);
  const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).join(' ') + ' ' + location.pathname);
  const brand = (hrefs.match(/\/brands\/([\w-]+)/) ?? [])[1];
  const branch = (hrefs.match(/\/branches\/([\w-]+)/) ?? [])[1];
  console.log('brand', brand, 'branch', branch);
  const pages = (process.env.PAGES ?? '').split(',').filter(Boolean);
  const all = [
    ['home', '/'], ['branch-menu', `/branches/${branch}/menu`], ['catalog', `/brands/${brand}/catalog`],
    ['branch-publish', `/branches/${branch}/publish`], ['brand-publish', `/brands/${brand}/publish`],
    ['import', `/brands/${brand}/import`], ['menus', `/brands/${brand}/menus`], ['offers', `/brands/${brand}/offers`],
    ['design', `/brands/${brand}/design`], ['banners', `/brands/${brand}/banners`], ['bulk', `/brands/${brand}/bulk`],
    ['branches', `/brands/${brand}/branches`], ['brand-history', `/brands/${brand}/history`], ['compare', `/brands/${brand}/compare`],
    ['overrides', `/branches/${branch}/overrides`], ['schedule', `/branches/${branch}/schedule`], ['qr', `/branches/${branch}/qr`],
    ['branch-history', `/branches/${branch}/history`], ['approvals', '/approvals'], ['team', '/team'], ['audit', '/audit'],
    ['analytics', '/analytics'], ['account', '/account'], ['notifications', '/notifications'],
  ].filter(([n]) => !pages.length || pages.includes(n));
  for (const [name, path] of all) {
    await page.goto(BASE + path);
    await page.waitForTimeout(1500);
    const r = await page.evaluate((w) => {
      const wide = [];
      const small = new Set();
      for (const el of document.querySelectorAll('body *')) {
        const b = el.getBoundingClientRect();
        if (!b.width || !b.height) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden') continue;
        let clipped = false;
        for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { clipped = true; break; } }
        if (!clipped && (b.right > w + 1 || b.left < -1)) wide.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} [${Math.round(b.left)}..${Math.round(b.right)}]`);
        if (el.matches('button, a[href], select, input:not([type=hidden]), [role=button], summary, label.check') && (b.height < 44 || b.width < 44) && !el.closest('.dialog-backdrop[hidden]')) small.add(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 24)}" ${Math.round(b.width)}x${Math.round(b.height)}`);
      }
      return { scroll: document.documentElement.scrollWidth, wide: wide.slice(0, 12), small: [...small].slice(0, 15), smallCount: small.size };
    }, width);
    await page.screenshot({ path: `${shots}/${name}.png`, fullPage: !!process.env.FULL });
    console.log(`\n## ${name} scrollWidth=${r.scroll}${r.scroll > width ? ' OVERFLOW' : ''} small=${r.smallCount}`);
    r.wide.forEach((x) => console.log('  wide ', x));
    r.small.forEach((x) => console.log('  small', x));
  }
  await b.close();
})();
