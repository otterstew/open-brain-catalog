// Drives the model leaderboard in AI Desk (ai.html) in a real browser against
// a stubbed MCP server: the four leader cards, ticking models to compare, the
// trade-off scatter and its model list, the boards for every other test, and
// the "Only models we could use" filter. Then runs the share build's
// stripping and checks the colleague copy draws the same leaderboard.
// No deployment and no access key needed.
//
//   npm i playwright
//   node tests/ai_desk_scores_test.js
//
// Set CHROME_PATH to use a browser other than Playwright's own.

const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const FILE = path.resolve(__dirname, '..', 'ai.html');
const MCP = 'https://uftlxeahciewiitclkbu.supabase.co/functions/v1/open-brain-mcp';

// Made-up models; the shape matches the "AI model scores" note.
const R = (model, lab, route, o) => ({ model, lab, setting: 'Max', route, overall: null, work: null, hle: null, coding: null, banking: null, longdocs: null, accuracy: null, science: null, arena: null, price: null, speed: null, ...o });
const ROWS = [
  R('Alpha 3', 'Lab A', 'none',     { overall: 65, accuracy: 40, price: 16, speed: 111, work: 70 }),
  R('Beta 2',  'Lab B', 'possible', { overall: 62, accuracy: 46, price: 8,  speed: 96,  work: 68, hle: 50 }),
  R('Gamma 1', 'Lab C', 'none',     { overall: 62, accuracy: 30, price: 6,  speed: 49,  work: 68, hle: 50 }),
  R('Delta 4', 'Lab D', 'inuse',    { overall: 47, accuracy: 22, price: 8,  speed: 87,  work: 55, hle: 49 }),
  R('Eps 5',   'Lab E', 'selfhost', { overall: 33, accuracy: -5, price: 0.52, speed: 208 }),
  R('Zeta 6',  'Lab F', 'eu',       { overall: 26, accuracy: -5, price: 2.06 }),
  R('Eta 7',   'Lab G', 'none',     { overall: 41, accuracy: 30, price: 1.5, speed: 132 }),
];
const NOTE = { id: '33333333-3333-3333-3333-333333333333', created_at: '2026-10-07T09:00:00Z',
  metadata: { title: 'AI model scores', topics: ['AI Dashboard', 'AI tools and data location', 'AI model scores'], updated_date: '2026-11-30' },
  content: '# AI model scores\n\nHow they score.\n\n```scores\n' + JSON.stringify(ROWS) + '\n```\n\n## Read with care\nScores move weekly.' };

function shareBuild(src, snapshot) {
  const out = src.replace(/^[ \t]*\/\/ <owner>[ \t]*$[\s\S]*?^[ \t]*\/\/ <\/owner>[ \t]*$/gm, '').split('\n').filter(l => !/\/\/ owner\s*$/.test(l)).join('\n');
  return out.replace('const SNAPSHOT = null;', 'const SNAPSHOT = ' + JSON.stringify(snapshot) + ';');
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)|jsdelivr|Failed to load resource/.test(m.text())) errors.push('CONSOLE: ' + m.text()); });
  await page.route(u => u.href.startsWith(MCP), route => route.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify([NOTE]) }] } }) }));
  await page.route(u => /system-health/.test(u.href), route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"checks":[]}' }));
  await ctx.addInitScript(() => {
    localStorage.setItem('openbrain.accessKey', 'test-key');
    sessionStorage.setItem('aidesk.view', JSON.stringify({ section: 'AI tools and data location' }));
  });
  await page.goto('file://' + FILE);
  await page.waitForSelector('#scplot svg');

  const results = [];
  const check = (label, ok, extra) => results.push({ label, ok, extra });
  const cardNames = (i) => page.locator('.sc-card').nth(i).locator('.vb-nm').allTextContents();

  // --- leader cards ---
  check('four leader cards: overall, accuracy, speed, price', JSON.stringify(await page.locator('.sc-card h3').allTextContents()) === '["Overall","Accuracy","Speed","$ per M tokens"]');
  check('each card shows the top five', (await cardNames(0)).length === 5 && (await cardNames(0))[0] === 'Alpha 3');
  check('price ranks the cheapest first', JSON.stringify((await cardNames(3)).slice(0, 2)) === '["Eps 5","Eta 7"]', await cardNames(3));
  check('a card counts the models not tested', /1 not tested yet/.test(await page.locator('.sc-card').nth(2).innerText()));
  check('bars for models we could use are marked', await page.locator('.sc-card').first().locator('.vb-col.can').count() === 2);
  await page.click('[data-sopen="accuracy"]');
  check('the arrows open every model', await page.locator('.sc-card.open .vb-col').count() === 7);
  check('negative scores hang below the line', await page.locator('.sc-card.open .vb-bar.neg').count() === 2);
  await page.click('[data-sopen="accuracy"]');
  check('and close back to five', await page.locator('.sc-card.open').count() === 0 && (await cardNames(1)).length === 5);

  // --- compare ---
  check('the table lists every model', await page.locator('.sc-tbl tbody tr').count() === 7);
  check('the overall leader carries the trophy', await page.locator('.sc-tbl tbody tr').first().locator('.ph-trophy').count() === 1);
  await page.check('[data-spick="Beta 2"]');
  check('one tick asks for another', /1 model selected/.test(await page.locator('.sc-pick').innerText()) && await page.locator('.sc-cmp').count() === 0);
  await page.check('[data-spick="Delta 4"]');
  check('two ticks show them side by side', await page.locator('.sc-cmp thead th').count() === 3 && /2 models selected/.test(await page.locator('.sc-pick').innerText()));
  const accRow = await page.locator('.sc-cmp tbody tr', { hasText: 'Accuracy' }).locator('td.best').allTextContents();
  check('the better of them is bold', JSON.stringify(accRow) === '["46"]', accRow);
  check('the checkbox keeps focus after the redraw', await page.evaluate(() => document.activeElement && document.activeElement.dataset.spick === 'Delta 4'));
  await page.click('th[data-ssort="price"]');
  const first = await page.locator('.sc-tbl tbody tr td.m').first().innerText();
  check('a column header ranks by it (price: cheapest first)', first.startsWith('Eps 5'), first);
  check('ticks survive sorting', await page.locator('.sc-tbl tbody tr.pick').count() === 2);
  await page.click('[data-sclear]');
  check('Clear unticks them all', await page.locator('.sc-tbl tbody tr.pick').count() === 0 && await page.locator('.sc-cmp').count() === 0);

  // --- trade-off ---
  const dots = () => page.locator('#scplot circle[data-d]').count();
  check('one dot per model with both scores', await dots() === 7);
  check('the better-on-both corner is shaded', await page.locator('#scplot rect.tq').count() === 1);
  check('price runs on a doubling scale', (await page.locator('#scplot text.tl').allTextContents()).includes('$0.5'));
  await page.locator('#scplot .hit[aria-label^="Delta 4"]').dispatchEvent('pointerover');
  const tip = await page.locator('.sc-tip').innerText();
  check('a dot shows its figures', /Delta 4/.test(tip) && /In use/.test(tip) && /\$8/.test(tip), tip);
  await page.uncheck('[data-shide="Alpha 3"]');
  check('unticking a model hides its dot', await dots() === 6 && !(await page.locator('[data-sall]').isChecked()));
  await page.check('[data-sall]');
  check('All on brings them back', await dots() === 7);
  await page.uncheck('[data-sall]');
  check('All off hides every dot', await dots() === 0);
  await page.check('[data-sall]');
  await page.fill('[data-sfind]', 'zet');
  check('the search narrows the list', await page.locator('.sc-list label[data-sname]:visible').count() === 1);
  await page.fill('[data-sfind]', '');
  await page.selectOption('[data-sx]', 'speed');
  check('another axis redraws the plot (speed: 1 not tested)', await dots() === 6 && /Speed/.test(await page.locator('#scplot').innerText()));

  // --- boards ---
  check('a board for each of the other seven tests', await page.locator('.sc-board').count() === 7);
  const work = await page.locator('.sc-board').first().locator('tbody td:first-child').allTextContents();
  check('ties share a rank', JSON.stringify(work) === '["1","2","2","4"]', work);

  // --- filter ---
  await page.check('[data-susable]');
  check('the filter keeps only models we could use', await page.locator('.sc-tbl tbody tr').count() === 4 && await dots() === 3);
  await page.uncheck('[data-susable]');

  // --- phone ---
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(250);
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check('no sideways scroll on a phone', !sideways);
  check('the plot redraws to the phone width', await page.evaluate(() => +document.querySelector('#scplot svg').getAttribute('width') <= 390));

  check('no errors', errors.length === 0, errors);

  // --- the colleague copy ---
  const tmp = path.join(os.tmpdir(), 'ai_share_scores_' + process.pid + '.html');
  fs.writeFileSync(tmp, shareBuild(fs.readFileSync(FILE, 'utf8'), { built: '2026-11-30T09:00:00Z', notes: [NOTE] }));
  const share = await ctx.newPage();
  const shareErr = [];
  share.on('pageerror', e => shareErr.push(e.message));
  await share.goto('file://' + tmp);
  await share.waitForSelector('#scplot svg', { timeout: 8000 }).catch(() => {});
  check('the shared copy draws the leaderboard', await share.locator('.sc-card').count() === 4 && await share.locator('#scplot circle[data-d]').count() > 0, shareErr);
  fs.unlinkSync(tmp);

  await browser.close();
  let failed = 0;
  for (const r of results) { if (!r.ok) failed++; console.log((r.ok ? 'PASS ' : 'FAIL ') + r.label + (r.ok || r.extra === undefined ? '' : '  ' + JSON.stringify(r.extra))); }
  console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
