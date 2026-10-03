// Browser walk-through of the dashboard against a freshly seeded local stack. Needs Playwright (not a
// project dependency): run `npm run seed`, then `npm run dev > .data/dev.log` and `npm run dashboard`,
// then `node scripts/dashboard-e2e.cjs`. Invitation links are read from the API's printed emails.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = 'http://localhost:5173';
const PW = 'local-test-password';
const shots = process.env.SHOTS ?? '.data/e2e';
fs.mkdirSync(shots, { recursive: true });
const errors = [];
const inviteLink = (email) => {
  const log = fs.readFileSync(process.env.DEV_LOG ?? '.data/dev.log', 'utf8');
  const re = new RegExp(`\\[email to ${email.replace('.', '\\.')}\\][\\s\\S]*?(http://localhost:5173/accept-invite\\?token=[\\w-]+)`, 'g');
  let m, last; while ((m = re.exec(log))) last = m[1]; return last;
};
async function signIn(page, email) {
  await page.goto(`${BASE}/sign-in`);
  await page.fill('input[type=email]', email);
  await page.fill('input[type=password]', PW);
  await page.click('button.primary');
  await page.waitForSelector('.topbar');
}
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::/.test(m.text()) && errors.push('console: ' + m.text()));
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };

  await step('owner signs in', async () => { await signIn(page, 'owner1@local.test'); await page.waitForSelector('.dish-row'); await page.screenshot({ path: `${shots}/01-branch-menu.png` }); });
  await step('catalog', async () => { await page.click('text=Catalog and master prices'); await page.waitForSelector('table.table'); await page.screenshot({ path: `${shots}/02-catalog.png` }); });
  await step('owner edits a master price', async () => {
    await page.fill('input[type=search]', 'Pickles');
    await page.click('tr:has-text("Pickles") >> text=Edit');
    await page.fill('input[inputmode=decimal]', '360');
    await page.screenshot({ path: `${shots}/03-edit-dish.png` });
    await page.click('text=Save to draft');
    await page.waitForSelector('.notice-success');
  });
  await step('import preview', async () => {
    await page.click('text=Import a menu');
    await page.setInputFiles('input[type=file]', require('path').resolve(__dirname, '../tests/seekh-mashwy-test-prices.xlsx'));
    await page.click('text=Check the file');
    await page.waitForSelector('.issues');
    await page.screenshot({ path: `${shots}/04-import-preview.png`, fullPage: false });
  });
  await step('publish page shows changes and preview', async () => {
    await page.click('text=Preview and publish');
    await page.waitForSelector('text=Changes waiting to go live');
    await page.waitForSelector('.change-group');
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${shots}/05-publish.png` });
  });
  await step('owner publishes (self-approves)', async () => {
    await page.click('text=Publish to guests');
    await page.waitForSelector('.notice-success');
    const t = await page.textContent('.notice-success'); console.log('     ', t);
  });
  await step('team: add branch manager', async () => {
    await page.click('text=Team');
    await page.waitForSelector('table.table');
    await page.click('text=Add a person');
    await page.fill('.dialog input[type=email]', 'manager@local.test');
    await page.fill('.dialog label:has-text("Name") input', 'Branch Manager A');
    await page.selectOption('.dialog label:has-text("Role") select', { label: 'Branch manager' });
    await page.selectOption('.dialog label:has-text("Where") select', 'branch');
    await page.screenshot({ path: `${shots}/06-add-person.png` });
    await page.click('text=Add and send invitation');
    await page.waitForSelector('.notice-success');
    await page.screenshot({ path: `${shots}/07-team.png` });
  });
  await step('roles tab', async () => { await page.click('button[role=tab]:has-text("Roles")'); await page.click('tr:has-text("Branch manager") >> text=Edit'); await page.waitForSelector('.cap-groups'); await page.screenshot({ path: `${shots}/08-role-editor.png` }); await page.click('.dialog button:has-text("Cancel")'); });
  await step('rules tab', async () => { await page.click('button[role=tab]:has-text("Approval rules")'); await page.waitForSelector('text=Exceptions for a brand or branch'); await page.screenshot({ path: `${shots}/09-rules.png` }); });

  // Branch manager: accept invite, change branch price, ask approval
  const ctx2 = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const m = await ctx2.newPage();
  m.on('pageerror', (e) => errors.push('pageerror(m): ' + e.message));
  await step('manager accepts invite', async () => {
    const link = inviteLink('manager@local.test'); if (!link) throw new Error('no invite link in log');
    await m.goto(link);
    await m.fill('input[autocomplete=new-password] >> nth=0', PW);
    await m.fill('input[autocomplete=new-password] >> nth=1', PW);
    await m.click('button.primary');
    await m.waitForSelector('.dish-row');
    await m.screenshot({ path: `${shots}/10-mobile-branch-menu.png` });
  });
  await step('manager marks Lamb Chops sold out (live now)', async () => {
    await m.fill('input[type=search]', 'Lamb Chops');
    await m.click('.dish-row:has-text("Lamb Chops") >> button:has-text("Sold out")');
    await m.waitForSelector('.notice-success');
    console.log('     ', await m.textContent('.notice-success'));
    await m.screenshot({ path: `${shots}/11-mobile-sold-out.png` });
  });
  await step('manager sets branch price', async () => {
    await m.fill('input[type=search]', 'Spicy Potatoes');
    const input = m.locator('.dish-row:has-text("Spicy Potatoes") .price-input input').first();
    await input.fill('299'); await input.press('Enter');
    await m.waitForSelector('.notice-success:has-text("299")');
  });
  await step('manager publish blocked, asks approval', async () => {
    await m.click('button.menu-toggle'); await m.click('text=Preview and publish');
    await m.waitForSelector('text=Needs approval');
    await m.click('text=Publish to guests');
    await m.waitForSelector('.notice-error');
    console.log('     ', await m.textContent('.notice-error'));
    await m.fill('textarea', 'Test price change');
    await m.click('button:has-text("Ask for approval")');
    await m.locator('.phone').screenshot({ path: `${shots}/12b-mobile-preview.png` });
    await m.waitForSelector('text=Waiting for a decision');
    await m.screenshot({ path: `${shots}/12-mobile-approval-requested.png`, fullPage: false });
  });
  await step('owner2 approves', async () => {
    const ctx3 = await b.newContext({ viewport: { width: 1360, height: 900 } });
    const o2 = await ctx3.newPage();
    await signIn(o2, 'owner2@local.test');
    await o2.click('text=Approvals');
    await o2.waitForSelector('.request-link');
    await o2.screenshot({ path: `${shots}/13-approvals.png` });
    await o2.click('.request-link');
    await o2.waitForSelector('text=Changes');
    await o2.screenshot({ path: `${shots}/14-approval-detail.png` });
    await o2.click('button:has-text("Approve")');
    await o2.waitForSelector('.notice-success');
  });
  await step('manager publishes approved change', async () => {
    await m.reload();
    await m.waitForSelector('text=Approved. Ready to publish.');
    await m.click('text=Publish to guests');
    await m.waitForSelector('.notice-success:has-text("Published")');
  });
  await step('guest menu shows branch price and sold out', async () => {
    const qr = await m.locator('.qr-row a').first().getAttribute('href');
    const g = await ctx2.newPage();
    await g.goto(qr + '?lang=en');
    const dish = (name) => g.locator(`.dish:has(h3:text-is("${name}"))`).first();
    if (!/EGP 299\b/.test(await dish('Spicy Potatoes').locator('.price').innerText())) throw new Error('branch price not live');
    // The manager marked the first "Lamb Chops…" row sold out; several dishes start with that name.
    if (!(await g.locator('.dish:has(h3:has-text("Lamb Chops")) .tag.sold').count())) throw new Error('sold out not live');
  });
  await step('audit log', async () => { await page.click('text=Activity log'); await page.waitForSelector('table.table'); await page.screenshot({ path: `${shots}/15-audit.png` }); });
  await step('super admin console', async () => {
    const ctx4 = await b.newContext({ viewport: { width: 1360, height: 900 } });
    const a = await ctx4.newPage();
    await signIn(a, 'admin@local.test');
    await a.click('.request-link');
    await a.waitForSelector('text=Owners');
    await a.screenshot({ path: `${shots}/16-console.png` });
  });
  console.log('failed:', failed); process.exitCode = failed ? 1 : 0; console.log('errors:', errors.length ? errors.join('\n') : 'none');
  await b.close();
})();
