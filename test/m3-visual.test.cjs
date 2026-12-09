const test = require('node:test');
const assert = require('node:assert/strict');
const { cases, render, unauthorized } = require('../tools/visual/fixture.cjs');
const { chromium } = require('playwright-core');
const { createServer } = require('node:http');
const { once } = require('node:events');

test('actual Hydro templates render all fixture states with escaped values and consistent counts', () => {
  for (const [view, states] of Object.entries(cases))
    for (const state of states) {
      const html = render(view, state);
      assert.ok(html.includes('data-aw-page="' + view + '"'), view + ' ' + state);
      assert.doesNotMatch(html, /{[{%]/);
    }
  const html = render('reports', 'mixed');
  assert.match(html, /全部记录 \(7\)/);
  assert.equal((html.match(/data-aw-report-source=/g) || []).length, 7);
  assert.match(html, /000BAB10/);
  assert.match(html, /4 份/);
  assert.match(html, /3 份/);
  assert.doesNotMatch(render('workbench', 'mixed'), /站点额度 \/ 充值|Stripe 收据/);
  console.log('Rendered', Object.values(cases).flat().length, 'Hydro template states.');
});

test('Hydro permission gate rejects before quota or account reads', async () => {
  assert.doesNotMatch(await unauthorized(), /额度|Stripe/);
});

test(
  'Chromium polls visible active work only, preserves focus, prevents overlap and stops on terminal/pagehide',
  { skip: !process.env.TEST_CHROMIUM },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.TEST_CHROMIUM,
      chromiumSandbox: process.env.TEST_CHROMIUM_NO_SANDBOX !== '1',
      args: ['--disable-dev-shm-usage'],
    });
    t.after(() => browser.close());
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'text/html;charset=utf-8');
      res.end(render('workbench', 'mixed'));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const page = await browser.newPage();
    let calls = 0,
      finish;
    await page.route('**/fixture/workbench/mixed', async (route) => {
      calls++;
      await new Promise((r) => (finish = r));
      await route.fulfill({ contentType: 'text/html', body: render('workbench', 'completed') });
    });
    await page.clock.install();
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.getByRole('button', { name: /全部/ }).focus();
    // Explicitly drive the same document visibility events used by the browser lifecycle.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.runFor(12010);
    assert.equal(calls, 0);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.runFor(6001);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(calls, 1);
    await page.clock.runFor(12001);
    assert.equal(calls, 1);
    finish();
    await page.locator('tr[data-aw-task-status="completed"]').waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-aw-task-status="pending"]'));
    assert.equal(await page.evaluate(() => document.activeElement.dataset.awFilter), 'all');
    await page.clock.runFor(12001);
    assert.equal(calls, 1);
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
    await page.clock.runFor(12001);
    assert.equal(calls, 1);
  },
);

test(
  'Chromium refreshes a running detail through its GET URL, keeps manual focus and stops after failure',
  { skip: !process.env.TEST_CHROMIUM },
  async (t) => {
    const browser = await chromium.launch({
      executablePath: process.env.TEST_CHROMIUM,
      chromiumSandbox: process.env.TEST_CHROMIUM_NO_SANDBOX !== '1',
      args: ['--disable-dev-shm-usage'],
    });
    t.after(() => browser.close());
    let gets = 0;
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'text/html;charset=utf-8');
      if (req.url.startsWith('/detail?taskId=')) {
        gets++;
        assert.equal(req.method, 'GET');
        res.end(render('detail', 'failed'));
      } else res.end(render('detail', 'running'));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const page = await browser.newPage();
    await page.clock.install();
    await page.goto('http://127.0.0.1:' + server.address().port + '/detail');
    await page.getByRole('link', { name: '手动刷新状态' }).focus();
    await page.clock.runFor(6100);
    await page.locator('[data-aw-detail-state="failed"]').waitFor();
    assert.match(await page.evaluate(() => document.activeElement.textContent), /手动刷新状态/);
    await page.clock.runFor(18010);
    assert.equal(gets, 1);
  },
);
