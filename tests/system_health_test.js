// System health under More (Stewart, 24 Dec 2026: "move the system health
// check/dashboard from AI Desk to my journal. it can go under more"). Drives
// the page against a stand-in server.
//
//   node tests/system_health_test.js
//   SHOTS=/some/folder node tests/system_health_test.js   (also saves screenshots)

const { chromium } = require('playwright');
const path = require('path');
const PAGE = 'file://' + path.resolve(__dirname, '..', 'index.html');
const FN = 'https://uftlxeahciewiitclkbu.supabase.co/functions/v1/';

const at = '2026-12-24T10:30:03Z';
const row = (check_id, app, name, status, detail, extra) => Object.assign({ check_id, app, name, half: 'cloud', status, needs_mac: null, detail, status_since: '2026-12-22T09:30:00Z', last_ok_at: at, checked_at: at }, extra);
const CHECKS = [
  row('site:catalog', 'Catalog', 'openbrain.thewishingstream.com', 'ok', 'Up (HTTP 200).'),
  row('cron:link', 'Open Brain archive and MCP server', 'link-similar-notes', 'ok', 'Last ran Thu 24 Dec, 10:20.'),
  row('linkedin:week', 'LinkedIn poster', 'No LinkedIn post has gone out this week', 'warn', 'A post is waiting for you. On the Mac, tell Claude: "go LinkedIn". Technical detail, for Claude: [LinkedIn post this week] waiting <b>x</b>'),
  row('task:figures', 'Website', 'The weekly Google figures', 'fail', 'The search figures are out of date. Tell Claude: "the figures job has a problem". Technical detail, for Claude: [website-search-figures] no session', { half: 'mac' }),
  row('task:vrbo', 'Vrbo calendars and guest details', 'vrbo-guest-details', 'waiting', 'Hasn’t run since its Wed 23 Dec slot.', { half: 'mac', needs_mac: 'Reads Vrbo through your signed-in Chrome.' }),
  row('cron:tick', 'Life Engine', 'Life Engine tick', 'paused', 'Switched off in pg_cron.'),
  row('security:mac:hooks', 'Security', 'Hooks and permissions changed', 'warn', 'secret-ish words'),
];

async function setup(browser, opts, server, hash) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(u => u.href.startsWith(FN), async route => {
    const req = route.request();
    if (req.url().includes('/system-health')) {
      server.calls.push(req.method() + ' ' + req.url().slice(FN.length) + ' ' + req.headers()['x-brain-key']);
      if (server.down) return route.fulfill({ status: 500, body: 'no' });
      const body = req.method() === 'POST' ? { ok: true } : { checks: server.checks, cloud: { ran_at: at }, mac: { ran_at: '2026-12-24T09:19:54Z' } };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    const b = JSON.parse(req.postData() || '{}');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: b.id, result: { content: [{ type: 'text', text: '[]' }] } }) });
  });
  if (!process.env.SHOTS) await page.route(/fonts\.(googleapis|gstatic)|jsdelivr/, r => r.abort());
  await ctx.addInitScript(() => localStorage.setItem('openbrain.accessKey', 'test-key'));
  await page.goto(PAGE + (hash || ''));
  await page.waitForTimeout(1000);
  return { ctx, page, errors };
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const results = [];
  const check = (label, ok, extra) => results.push({ label, ok, extra });
  const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };
  const text = (page, sel) => page.$eval(sel, e => e.textContent);

  for (const scheme of ['dark', 'light']) for (const [size, viewport] of [['phone', { width: 360, height: 780 }], ['computer', { width: 1360, height: 900 }]]) {
    const on = `${scheme} ${size}: `;
    const server = { checks: CHECKS, calls: [] };
    const { ctx, page, errors } = await setup(browser, { viewport, colorScheme: scheme, timezoneId: 'Europe/Jersey', deviceScaleFactor: 2 }, server);
    await page.evaluate(() => showMoreScreen());
    await page.waitForTimeout(300);
    check(on + 'More says how things stand', await text(page, '[data-go="system"] .o-stone__sub') === '3 things need a look');
    await shot(page, `more-${scheme}-${size}`);
    await page.click('[data-go="system"]');
    await page.waitForTimeout(300);
    const titles = await page.$$eval('.sys-problem__title', e => e.map(x => x.textContent));
    check(on + 'problems first, failing on top, security counted last', JSON.stringify(titles) === JSON.stringify(['The weekly Google figures', 'No LinkedIn post has gone out this week', 'A security item needs a look']), titles);
    const body = await text(page, '.sys-screen');
    check(on + 'security is counted, never spelled out', !/Hooks and permissions|secret-ish/.test(body));
    check(on + 'server words are escaped', !(await page.$('.sys-problem__words b')) && body.includes('<b>x</b>'));
    const groups = await page.$$eval('.sys-group > summary', e => e.map(x => x.textContent.trim()));
    check(on + 'the rest is grouped', JSON.stringify(groups) === JSON.stringify(['Waiting for the Mac 1', 'Working 2', 'Paused 1', 'How this works']), groups);
    check(on + 'and folded', !(await page.isVisible('.sys-check')));
    check(on + 'no sideways scroll', await page.evaluate(() => main.scrollWidth <= main.clientWidth && document.documentElement.scrollWidth <= innerWidth));
    await shot(page, `system-${scheme}-${size}`);
    await page.click('.sys-group > summary');
    await page.click('.sys-check > summary');
    check(on + 'a check opens to its facts', /Needs the Mac\?Yes: Reads Vrbo/.test(await text(page, '.sys-check__body')));
    await page.click('.sys-group:last-child > summary');
    await shot(page, `system-open-${scheme}-${size}`);

    server.checks = CHECKS.filter(c => c.status === 'ok');
    server.calls.length = 0;
    await page.click('.sys-run');
    await page.waitForTimeout(300);
    check(on + 'Check now runs it, then reads it', JSON.stringify(server.calls) === JSON.stringify(['POST system-health/run test-key', 'GET system-health test-key']), server.calls);
    check(on + 'all well says so', /Everything is working/.test(await text(page, '.sys-status')) && !(await page.$('.sys-problem')));
    server.down = true;
    await page.click('.sys-run');
    await page.waitForTimeout(300);
    check(on + 'a failed check says so and keeps what it had', /Couldn’t check.*HTTP 500.*Below is what it said/.test(await text(page, '.sys-status')) && !!(await page.$('.sys-group')), await text(page, '.sys-status'));
    await page.click('.sys-screen .own-back');
    check(on + 'back to More', await text(page, '.more-title') === 'More');
    await page.goBack();
    await page.waitForTimeout(200);
    check(on + 'the browser’s Back returns to it', !!(await page.$('.sys-screen')));
    check(on + 'no page errors', !errors.length, errors);
    await ctx.close();
  }

  const server = { checks: CHECKS, calls: [] };
  const { ctx, page, errors } = await setup(browser, { viewport: { width: 390, height: 800 } }, server, '#health');
  check('the Telegram link opens it', !!(await page.$('.sys-problem')) && !page.url().includes('#'));
  await page.evaluate(() => { showMoreScreen(); location.hash = '#health'; });
  await page.waitForTimeout(300);
  check('and does when the app is already open', !!(await page.$('.sys-problem')) && !page.url().includes('#'));
  check('link: no page errors', !errors.length, errors);
  await ctx.close();

  await browser.close();
  results.forEach(r => console.log((r.ok ? 'ok    ' : 'FAIL  ') + r.label + (r.ok || r.extra === undefined ? '' : ' — ' + JSON.stringify(r.extra))));
  const bad = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - bad} of ${results.length} passed`);
  process.exit(bad ? 1 : 0);
})();
