// Hidden tags, the wider Organise column and Ask within the filter
// (Stewart, 8 Dec 2026: "I want the ability to see the tags (maybe in organise
// view only the column could expand?) and I want to be able to have them
// filtered so that the filter is retained when I close Open Brain, so that I
// don't see a bunch of old design notes by default. There should be the option
// to reset all to show all tags again ... when I am filtered and ask Claude a
// question using 'ask' it should default to only a search of the filtered
// items."). Drives the page against a stand-in server.
//
//   CHROME_PATH=... node tests/tag_hide_test.js
//   SHOTS=/some/folder node tests/tag_hide_test.js   (also saves screenshots)

const { chromium } = require('playwright');
const path = require('path');
const PAGE = 'file://' + path.resolve(__dirname, '..', 'index.html');
const MCP = 'https://uftlxeahciewiitclkbu.supabase.co/functions/v1/open-brain-mcp';

const id = i => '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0');
const LONG = 'Claude Code automation, hooks and scheduled tasks';
const TOPICS = ['Meditation', 'AI tools', 'Open Brain design', 'Book', LONG, 'Poetry'];
const thoughts = [];
for (let i = 0; i < 36; i++) {
  const topics = [TOPICS[i % TOPICS.length]];
  if (i % 12 === 2) topics.push('Meditation');   // a design note that is also about meditation
  thoughts.push({ id: id(i), content: 'Body of note ' + i, created_at: new Date(Date.UTC(2026, 7, 1 + i)).toISOString(),
    metadata: { type: i % 2 ? 'observation' : 'reference', title: 'Note number ' + i, topics } });
}
const design = thoughts.filter(t => t.metadata.topics.includes('Open Brain design')).length;   // 6
const askBodies = [];

function handle(body) {
  const { method, params, id: rid } = body;
  const reply = text => ({ jsonrpc: '2.0', id: rid, result: { content: [{ type: 'text', text }] } });
  if (method !== 'tools/call') return { jsonrpc: '2.0', id: rid, result: {} };
  if (params.name === 'list_thoughts') return reply(JSON.stringify((params.arguments || {}).topic ? [] : thoughts));
  if (params.name === 'topic_vocabulary') return reply(JSON.stringify({
    headings: { Meditation: { heading: 'Practice' }, 'AI tools': { heading: 'AI' }, [LONG]: { heading: 'AI' },
                'Open Brain design': { heading: 'Projects and builds' },
                Book: { heading: 'Books & Writing' }, Poetry: { heading: 'Books & Writing', parent: 'Book' } },
    sides: {}, parents: {}, personal: {} }));
  return reply('[]');
}

async function setup(browser, viewport, opts = {}) {
  const ctx = await browser.newContext(Object.assign({ viewport }, opts));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(u => u.href.startsWith(MCP), async route => {
    const url = route.request().url();
    const body = JSON.parse(route.request().postData() || '{}');
    if (url.endsWith('/ask')) {
      askBodies.push(body);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ answer: 'An answer [1].', notes: [{ n: 1, id: id(0), title: 'Note number 0' }], steps: [], seen: 1, model: 'test' }) });
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(handle(body)) });
  });
  await page.route(/fonts\.(googleapis|gstatic)/, r => r.abort());
  await ctx.addInitScript(() => {
    localStorage.setItem('openbrain.accessKey', 'test-key');
    if (!localStorage.getItem('ob.railTagsOpen')) localStorage.setItem('ob.railTagsOpen', JSON.stringify(['AI', 'Projects and builds', 'Practice', 'Books & Writing']));
  });
  await page.goto(PAGE);
  await page.waitForTimeout(1000);
  return { ctx, page, errors };
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const results = [];
  const check = (label, ok, extra) => results.push({ label, ok, extra });
  const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };
  const count = page => page.$eval('.lh-count', e => parseInt(e.textContent, 10));

  // ---------- the Mac ----------
  const { ctx, page, errors } = await setup(browser, { width: 1360, height: 860 });
  check('all notes listed at first', await count(page) === 36, await count(page));
  const railW = () => page.$eval('.ob-rail', e => e.getBoundingClientRect().width);
  const narrow = await railW();
  await shot(page, '1-rail-normal');

  await page.click('[data-organise]');
  await page.waitForTimeout(200);
  const wide = await railW();
  check('Organise widens the tag column', wide > narrow + 100, { narrow, wide });
  const longName = await page.$eval(`.ob-railtag[data-label="${LONG}"] .ob-railtag__name`, e => ({ sw: e.scrollWidth, cw: e.clientWidth, h: e.getBoundingClientRect().height }));
  check('a long tag name is shown whole in Organise', longName.sw <= longName.cw + 1, longName);
  check('every tag has an eye in Organise', await page.$$eval('[data-hide-tag]', b => b.length) === TOPICS.length);

  await page.click('[data-hide-tag="open brain design"]');
  await page.waitForTimeout(200);
  await shot(page, '2-organise-hidden');
  check('hiding a tag takes its notes off the list', await count(page) === 36 - design, await count(page));
  check('the rail says what is hidden', /Hiding 1 tag · 6 notes/.test(await page.$eval('.ob-railtags__hidden', e => e.textContent)));
  check('the list carries a Hiding chip', await page.$$eval('.lh-chip', b => b.some(x => /Hiding 1 tag/.test(x.textContent))));
  check('no Clear all for hidden tags alone', !(await page.$('.lh-clear')));
  const headColours = await page.evaluate(() => ['Projects and builds', 'AI'].map(h => getComputedStyle(document.querySelector(`.ob-railhead__btn[data-heading="${h}"]`)).color));
  check('a heading with every tag hidden is dimmed', headColours[0] !== headColours[1], headColours);

  await page.click('[data-organise]');   // Done
  await page.waitForTimeout(200);
  check('Done puts the column back', Math.abs(await railW() - narrow) < 2, await railW());
  check('one reset, not two: no Show all beside Show all tags', !(await page.$('[data-tags-clear]')) || !(await page.$('[data-tags-unhide]')));
  check('a hidden tag is marked in the rail', !!(await page.$('.ob-railrow.is-hidden [data-tag="open brain design"] .ob-railtag__off')));

  // ---- it survives closing the app
  await page.reload();
  await page.waitForTimeout(1000);
  check('hidden after reopening', await count(page) === 36 - design, await count(page));
  check('stored on the device', JSON.parse(await page.evaluate(() => localStorage.getItem('ob.hiddenTags'))).includes('open brain design'));

  // ---- picking the hidden tag on purpose shows its notes
  await page.click('.ob-railtag[data-tag="open brain design"]');
  await page.waitForTimeout(200);
  check('picking a hidden tag shows its notes', await count(page) === design, await count(page));
  await page.click('.ob-railtag[data-tag="open brain design"]');
  await page.waitForTimeout(200);

  // ---- Meditation picked: the design note that is also about meditation stays hidden
  await page.click('.ob-railtag[data-tag="meditation"]');
  await page.waitForTimeout(200);
  const medAll = thoughts.filter(t => t.metadata.topics.includes('Meditation')).length;
  const medShown = thoughts.filter(t => t.metadata.topics.includes('Meditation') && !t.metadata.topics.includes('Open Brain design')).length;
  check('another tag picked: hidden notes stay hidden', await count(page) === medShown, { got: await count(page), medAll, medShown });

  // ---- Ask searches only the filtered notes by default
  await page.keyboard.press('Meta+j').catch(() => {});
  if (await page.$eval('#askPanel', e => e.hidden)) await page.click('.ob-rail [data-ask-open]');
  await page.waitForTimeout(200);
  await page.click('#askPanel [data-scope="brain"]');
  // Practice has only Meditation under it, so the filter reads as the heading.
  check('Ask shows the filter', await page.$eval('#askFilter', e => !e.hidden));
  check('Ask names the filter', /Only the \d+ notes in your filter: Practice · hiding 1 tag/.test(await page.$eval('#askFilterText', e => e.textContent)), await page.$eval('#askFilterText', e => e.textContent));
  await shot(page, '3-ask-filtered');
  await page.fill('#askInput', 'What have I written?');
  await page.press('#askInput', 'Enter');
  await page.waitForTimeout(400);
  const b1 = askBodies[askBodies.length - 1];
  const want = await page.evaluate(() => displayed.map(t => t.id));
  check('Ask sent the filtered ids', b1 && b1.only && JSON.stringify(b1.only.ids) === JSON.stringify(want) && want.length === medShown, b1 && b1.only);
  check('Ask sent the filter in words', b1 && b1.only && b1.only.label === 'Practice · hiding 1 tag', b1 && b1.only && b1.only.label);
  check('the answer says it was filtered', /filtered notes/.test(await page.$eval('.ob-ask__a .ob-ask__meta', e => e.textContent)));

  await page.click('#askFilterSwitch');   // All notes
  check('All notes says the filter is off', /not applied/.test(await page.$eval('#askFilterText', e => e.textContent)));
  await page.fill('#askInput', 'And across everything?');
  await page.press('#askInput', 'Enter');
  await page.waitForTimeout(400);
  check('All notes sends no filter', !askBodies[askBodies.length - 1].only);

  await page.click('#askPanel [data-scope="page"]');
  check('This page: no filter line', await page.$eval('#askFilter', e => e.hidden));
  await page.click('#askPanel [data-scope="brain"]');
  await page.click('#askClose');

  // ---- Clear all leaves hidden tags; Show all tags brings everything back
  const clear = await page.$('.lh-clear');
  if (clear) { await clear.click(); await page.waitForTimeout(200); }
  check('Clear all keeps tags hidden', await count(page) === 36 - design, await count(page));
  await page.click('[data-tags-unhide]');
  await page.waitForTimeout(200);
  check('Show all tags shows every note', await count(page) === 36, await count(page));
  check('Show all tags forgets the hidden list', JSON.parse(await page.evaluate(() => localStorage.getItem('ob.hiddenTags'))).length === 0);

  // ---- no filter: Ask has no filter line and sends none
  await page.click('.ob-rail [data-ask-open]');
  await page.waitForTimeout(150);
  check('no filter, no filter line', await page.$eval('#askFilter', e => e.hidden));
  await page.fill('#askInput', 'Anything?');
  await page.press('#askInput', 'Enter');
  await page.waitForTimeout(400);
  check('no filter, nothing sent', !askBodies[askBodies.length - 1].only);
  await page.click('#askClose');

  // ---- hiding a whole heading
  await page.click('[data-organise]');
  await page.click('[data-hide-heading="AI"]');
  await page.waitForTimeout(200);
  const aiNotes = thoughts.filter(t => t.metadata.topics.some(x => x === 'AI tools' || x === LONG)).length;
  check('hiding a heading hides its tags', await count(page) === 36 - aiNotes, { got: await count(page), aiNotes });
  await page.click('[data-hide-heading="AI"]');
  await page.waitForTimeout(200);
  check('and shows them again', await count(page) === 36, await count(page));
  await page.click('[data-organise]');
  // ---- Cards say what is hidden
  await page.click('[data-organise]');
  await page.click('[data-hide-tag="open brain design"]');
  await page.click('[data-organise]');
  await page.click('[data-lh-view="cards"]');
  await page.waitForTimeout(250);
  check('Cards name the hidden tags', /hiding 1 tag \(6 notes\)/.test(await page.$eval('.results--cards .results-filters', e => e.textContent)), await page.$eval('.results--cards .results-filters', e => e.textContent));
  await page.click('[data-lh-view="list"]').catch(() => {});
  await page.waitForTimeout(150);
  await page.evaluate(() => showAllTags());
  // ---- every tag's number is what clicking it shows (Stewart, 8 Dec: "it can
  // show as having 1 note on the tag column but nothing shows under notes")
  const railMatchesList = async (label) => {
    const tags = await page.$$eval('.ob-railtag[data-tag]', els => els.map(e => ({ tag: e.dataset.tag, n: +e.querySelector('.ob-railtag__n').textContent })));
    const bad = [];
    for (const t of tags) {
      await page.click(`.ob-railtag[data-tag="${t.tag}"]`);
      await page.waitForTimeout(60);
      const got = await page.evaluate(() => displayed.length);
      if (got !== t.n) bad.push({ tag: t.tag, column: t.n, list: got });
      await page.click(`.ob-railtag[data-tag="${t.tag}"]`);   // off again
      await page.waitForTimeout(40);
    }
    check('column number = notes shown, ' + label, bad.length === 0 && tags.length > 0, { bad, seen: tags.length });
  };
  await railMatchesList('nothing on');
  await page.evaluate(() => { hiddenTopics.add('open brain design'); saveHiddenTopics(); applyFilters(); });
  await railMatchesList('with a hidden tag');
  check('Meditation counts without the hidden design notes', await page.$eval('.ob-railtag[data-tag="meditation"] .ob-railtag__n', e => +e.textContent) === medShown);
  await page.evaluate(() => { activeTypes.add('reference'); applyFilters(); });
  await railMatchesList('with a kind picked');
  check('a kind picked: the warning names it', /Filter on: Reference/.test(await page.$eval('.ob-railtags__filtered', e => e.textContent)), await page.$eval('.ob-railtags__filtered', e => e.textContent));
  check('a kind picked: tags with nothing to show leave', (await page.$$('.ob-railtag[data-tag]')).length < TOPICS.length);
  await page.evaluate(() => { activeTypes.clear(); searchMode = true; lastSearchQuery = 'x'; displayed.baseResults = allThoughts.filter((t, i) => i % 3 === 0); applyFilters(); });
  await railMatchesList('in a search');
  check('a search: the warning is up', !!(await page.$('.ob-railtags__filtered')));
  // ---- while filtered, tags with nothing to show leave the column, with a warning
  // (Stewart, 8 Dec: "1. seems good probs with some sort of warning that a filter is on?")
  check('filtered: no tag shows 0', await page.$$eval('.ob-railtag[data-tag] .ob-railtag__n', els => els.every(e => +e.textContent > 0)));
  check('filtered: the warning names the search', /Filter on: search “x”/.test(await page.$eval('.ob-railtags__filtered', e => e.textContent)), await page.$eval('.ob-railtags__filtered', e => e.textContent));
  await page.evaluate(() => { displayed.baseResults = allThoughts.filter(t => t.topics.includes('Book')); applyFilters(); });
  const left = await page.$$eval('.ob-railtag[data-tag]', els => els.map(e => e.dataset.tag));
  check('filtered: only tags with notes stay', JSON.stringify(left) === JSON.stringify(['book']), left);
  check('filtered: a heading with nothing left goes', !(await page.$('.ob-railhead__btn[data-heading="AI"]')));
  check('filtered: says how many tags are left out', /\(5 left out\)/.test(await page.$eval('.ob-railtags__filtered', e => e.textContent)));
  await page.click('[data-organise]');
  check('Organise still shows every tag', (await page.$$('.ob-railtag[data-tag]')).length === TOPICS.length);
  await page.click('[data-organise]');
  await page.click('[data-tags-filters-clear]');
  await page.waitForTimeout(800);
  check('Clear filter brings every tag back', (await page.$$('.ob-railtag[data-tag]')).length === TOPICS.length && !(await page.$('.ob-railtags__filtered')));
  check('Clear filter ends the search', await page.evaluate(() => !searchMode));
  await page.evaluate(() => { searchMode = false; lastSearchQuery = ''; showAllTags(); });
  check('no errors on the Mac', errors.length === 0, errors);
  await ctx.close();

  // ---------- the phone: the Filter panel's Hide tags ----------
  const ph = await setup(browser, { width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  const p = ph.page;
  await p.$eval('[data-lh-top]', b => b.click());
  await p.waitForTimeout(200);
  await p.$eval('#facetBtnTopics', b => b.click());
  await p.waitForTimeout(200);
  await p.$eval('.alpha-hide', b => b.click());
  await p.waitForTimeout(150);
  const chip = await p.$$('.chip.chip-hiding');
  check('Hide tags mode marks the chips', chip.length > 0);
  await p.evaluate(() => { const c = [...document.querySelectorAll('.chip.chip-hiding')].find(x => /Open Brain design/.test(x.textContent)); c.click(); });
  await p.waitForTimeout(200);
  await shot(p, '4-phone-hide-tags');
  check('phone: hiding works', await p.evaluate(() => displayed.length) === 36 - design, await p.evaluate(() => displayed.length));
  check('phone: the chip shows it hidden', await p.evaluate(() => [...document.querySelectorAll('.chip.chip-hidden')].some(x => /Open Brain design/.test(x.textContent))));
  await p.evaluate(() => { const b = [...document.querySelectorAll('.alpha-hide')].find(x => /Show all tags/.test(x.textContent)); b.click(); });
  await p.waitForTimeout(200);
  check('phone: Show all tags', await p.evaluate(() => displayed.length) === 36);
  check('no errors on the phone', ph.errors.length === 0, ph.errors);
  await ph.ctx.close();

  await browser.close();
  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed++;
    console.log((r.ok ? 'PASS ' : 'FAIL ') + r.label + (r.ok ? '' : '  ' + JSON.stringify(r.extra)));
  }
  console.log(`${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
