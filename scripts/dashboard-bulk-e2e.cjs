// Browser walk-through of bulk prices, dishes across branches, branch cloning, publishing branches
// together and deciding several approvals at once. Needs Playwright (not a project dependency) and a
// freshly seeded local stack: `npm run seed`, `npm run dev`, `npm run dashboard`, then
// `node scripts/dashboard-bulk-e2e.cjs`.
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const fs = require('fs');
const BASE = 'http://localhost:5173';
const shots = process.env.SHOTS ?? '.data/e2e-bulk';
fs.mkdirSync(shots, { recursive: true });
const errors = [];

(async () => {
  const b = await chromium.launch();
  let failed = 0;
  const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, e.message.split('\n')[0]); } };
  const open = async (email) => {
    const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::/.test(m.text()) && errors.push('console: ' + m.text()));
    page.on('dialog', (d) => d.accept());
    await page.goto(`${BASE}/sign-in`);
    await page.fill('input[type=email]', email);
    await page.fill('input[type=password]', 'local-test-password');
    await page.click('button.primary');
    await page.waitForSelector('.dish-row');
    return page;
  };
  const page = await open('owner1@local.test');
  const dialog = page.locator('.dialog');

  await step('previews and saves 10% more on a section, rounded to 5 EGP', async () => {
    await page.click('nav >> text=Change many at once');
    await page.locator('.chips .chip').nth(2).click();
    await page.locator('label:has-text("Percent") input').fill('10');
    await page.locator('label:has-text("Round to") select').selectOption('5');
    await page.click('button:has-text("Preview the new prices")');
    await page.waitForSelector('h2:has-text("will change")');
    const after = await page.locator('table tbody tr td:nth-child(3) strong').first().innerText();
    if (Number(after) % 5) throw new Error(`not rounded: ${after}`);
    await page.screenshot({ path: `${shots}/01-prices-preview.png`, fullPage: true });
    // Editing the change hides the old preview, so Save can only apply what was previewed.
    await page.locator('label:has-text("Percent") input').fill('20');
    if (await page.locator('button:has-text("to the draft")').count()) throw new Error('old preview still offered after editing the change');
    await page.locator('label:has-text("Percent") input').fill('10');
    await page.waitForSelector('button:has-text("to the draft")');
    await page.click('button:has-text("to the draft")');
    await page.waitForSelector('.notice-success >> text=changed in the draft');
  });

  await step('marks kofta sold out at both branches, live at once', async () => {
    await page.click('button:has-text("Dishes at branches")');
    await page.fill('input[type=search]', 'kofta');
    await page.locator('section:has(h2:has-text("Which dishes")) .check-list .check input').first().check();
    await page.click('.chip:has-text("Mark sold out")');
    await page.click('button:has-text("Preview")');
    await page.waitForSelector('td:has-text("sold out")');
    await page.screenshot({ path: `${shots}/02-branches-preview.png`, fullPage: true });
    await page.click('button:has-text("Save")');
    await page.waitForSelector('.notice-success >> text=already live at');
  });

  await step('opens a new branch set up like Test Branch A', async () => {
    await page.click('nav >> text=Branches');
    await page.click('.page-head button:has-text("New branch")');
    await dialog.locator('label:has-text("Name (English)") input').fill('Nasr City');
    await dialog.locator('input[dir=rtl]').fill('مدينة نصر');
    await page.screenshot({ path: `${shots}/03-new-branch.png` });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('.notice-success >> text=is set up like Test Branch A');
    await page.waitForSelector('tr:has-text("nasr-city")');
  });

  await step('copies Test Branch A setup onto Test Branch B', async () => {
    await page.click('tr:has-text("Test Branch B") >> text=Copy setup from another branch');
    await dialog.locator('select').selectOption({ label: 'Test Branch A' });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('.notice-success >> text=now sells the same');
    await page.screenshot({ path: `${shots}/04-branches.png`, fullPage: true });
  });

  await step('asks for approval on every branch at once', async () => {
    await page.click('nav >> text=Publish branches together');
    await page.waitForSelector('table.publish-all');
    await page.screenshot({ path: `${shots}/05-publish-together.png`, fullPage: true });
    await page.click('button:has-text("Ask for approval for")');
    await page.waitForSelector('.notice-success >> text=Approval requested for');
    await page.waitForSelector('.pill:has-text("Waiting")');
  });

  const page2 = await open('owner2@local.test');
  await step('a second Owner approves all the requests in one go', async () => {
    await page2.click('nav >> text=Approvals');
    await page2.waitForSelector('.bulk-decide');
    await page2.locator('.bulk-decide input[type=checkbox]').check();
    await page2.screenshot({ path: `${shots}/06-approvals.png`, fullPage: true });
    await page2.click('button:has-text("Approve 3")');
    await page2.waitForSelector('.notice-success >> text=Approved 3 requests');
  });

  await step('publishes the three branches together', async () => {
    await page.reload();
    await page.waitForSelector('.pill:has-text("Approved")');
    await page.click('button:has-text("Publish 3 branches")');
    await page.waitForSelector('.notice-success >> text=Published');
    await page.screenshot({ path: `${shots}/07-published.png`, fullPage: true });
  });

  await step('opens a fresh branch with every catalog dish', async () => {
    await page.click('nav >> text=Branches');
    await page.click('.page-head button:has-text("New branch")');
    await dialog.locator('label:has-text("Name (English)") input').fill('Maadi');
    await dialog.locator('input[dir=rtl]').fill('المعادي');
    await dialog.locator('select').selectOption({ value: '' });
    await dialog.locator('button.primary').click();
    await page.waitForSelector('.notice-success >> text=is ready with');
    await page.waitForSelector('tr:has-text("maadi")');
  });

  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  await b.close();
  if (failed || errors.length) process.exitCode = 1;
})();
