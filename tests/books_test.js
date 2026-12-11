// Books (Stewart, 11 Dec 2026: "log every book I read ... review all the books
// on a year by year basis ... write notes about each ... rate them ... link
// them to other books and ideas"). Drives the page against a stand-in server.
//
//   node tests/books_test.js
//   SHOTS=/some/folder node tests/books_test.js   (also saves screenshots)

const { chromium } = require('playwright');
const path = require('path');
const PAGE = 'file://' + path.resolve(__dirname, '..', 'index.html');
const MCP = 'https://uftlxeahciewiitclkbu.supabase.co/functions/v1/open-brain-mcp';

const id = i => '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0');
const note = (i, title, meta, content) => ({ id: id(i), content: content || title, created_at: new Date(Date.UTC(2026, 8, 1 + i)).toISOString(),
  metadata: Object.assign({ type: 'reference', title, topics: ['Book'] }, meta) });
let thoughts, wanted;
function fresh() {
  wanted = [
    { id: 'w1', title: 'Piranesi', author: 'Susanna Clarke', year: 2020, why: 'Recommended by Trisha', section: null, cover: null, position: 0, added: '2026-12-10', status: 'want' },
    { id: 'w2', title: 'Being You', author: 'Anil Seth', year: 2021, why: null, section: 'Mind, brain and science', cover: '2026/11/7837e8a5-6196-4cf1-89cc-cc979c509934.jpg', position: 1, added: '2026-09-20', status: 'want' },
  ];
  thoughts = [
    note(0, 'Determined', { author: 'Robert Sapolsky', finished_date: '2026-11-20', rating: 4, linked_thought_ids: [id(1)] }, 'Determined — Robert Sapolsky (2023)\n\n![Photo](photo:2026/11/d16b6f95-8115-467a-8ec9-68680f46e4e4.jpg)\n\nTHE BOOK'),
    note(1, 'Other Minds', { author: 'Peter Godfrey-Smith', finished_date: '2026-06-02', rating: 5, linked_thought_ids: [id(0)] }),
    note(2, 'The Uninhabitable Earth', { author: 'Stewart Morpurgo', finished_date: '2025-08-14' }, '# The Uninhabitable Earth — David Wallace-Wells (2019)\n\nMy notes.'),
    note(3, 'The Master and His Emissary', { author: 'Iain McGilchrist' }, 'The Master and His Emissary — Iain McGilchrist (2009)\n\nTHE BOOK'),
    note(4, 'Books I want to read', { author: 'Claude', topics: ['Book', 'Want to Read'] }),
    note(5, 'Free will is an illusion', { type: 'idea', topics: ['Philosophy'] }),
  ];
}
fresh();
const calls = [];
// A plain cover, drawn, so the screenshots show where covers sit.
const COVER = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="120"><rect width="80" height="120" fill="#c8743a"/><rect x="8" y="30" width="64" height="6" fill="#f3e3c3"/><rect x="8" y="42" width="40" height="4" fill="#f3e3c3"/></svg>');

function handle(body) {
  const { method, params, id: rid } = body;
  const reply = text => ({ jsonrpc: '2.0', id: rid, result: { content: [{ type: 'text', text }] } });
  if (method !== 'tools/call') return { jsonrpc: '2.0', id: rid, result: {} };
  const a = params.arguments || {};
  calls.push({ name: params.name, args: a });
  if (params.name === 'list_thoughts') return reply(JSON.stringify(a.topic ? [] : thoughts));
  if (params.name === 'update_thought') {
    const t = thoughts.find(x => x.id === a.id);
    if (a.content) t.content = a.content;
    ['finished_date', 'rating'].forEach(k => { if (k in a) { if (a[k] === null) delete t.metadata[k]; else t.metadata[k] = a[k]; } });
    if (a.reads) { t.metadata.reads = a.reads; const d = a.reads.filter(r => r.length === 10).pop(); if (d) t.metadata.finished_date = d; else delete t.metadata.finished_date; }
    return reply('Updated thought ' + a.id);
  }
  if (params.name === 'log_book') {
    const read = a.finished_date || (a.finished_year ? String(a.finished_year) : a.read_before ? 'before' : '2026-12-11');
    const had = thoughts.find(x => x.metadata.title === a.title);
    if (had) {
      const reads = had.metadata.reads || (had.metadata.finished_date ? [had.metadata.finished_date] : []);
      had.metadata.reads = [...reads, read].sort();
      return reply(`Logged "${a.title}" (your note already there), read ${had.metadata.reads.length} times now. id: ${had.id}`);
    }
    const t = note(thoughts.length, a.title, { author: a.author, rating: a.rating, reads: [read], finished_date: read.length === 10 ? read : undefined }, a.title + ' — ' + a.author + '\n\n' + (a.notes || ''));
    thoughts.push(t);
    return reply(`Logged "${a.title}" as a new book note, finished 11/12/2026, ${a.rating} stars, notes added. id: ${t.id}`);
  }
  if (params.name === 'link_thoughts') {
    const [x, y] = [a.id_a, a.id_b].map(k => thoughts.find(t => t.id === k));
    (x.metadata.linked_thought_ids = x.metadata.linked_thought_ids || []).push(y.id);
    (y.metadata.linked_thought_ids = y.metadata.linked_thought_ids || []).push(x.id);
    return reply('Linked');
  }
  if (params.name === 'find_book_by_isbn') return reply(JSON.stringify(a.isbn === '9780441013593'
    ? { found: true, isbn: a.isbn, title: 'Dune', author: 'Frank Herbert', year: '2005', cover: '2026/12/11111111-1111-4111-8111-111111111111.jpg', source: 'Open Library', note: null }
    : { found: false, isbn: a.isbn }));
  if (params.name === 'suggest_book_covers') return reply(JSON.stringify({ covers: [1, 2, 3].map(n => ({ url: 'https://covers.openlibrary.org/b/id/' + n + '-L.jpg', thumb: COVER, label: (2000 + n) + ', Publisher ' + n, source: 'Open Library' })) }));
  if (params.name === 'keep_book_cover') {
    const path = '2026/12/33333333-3333-4333-8333-33333333333' + (calls.filter(c => c.name === 'keep_book_cover').length % 10) + '.jpg';
    if (a.id) { const t = thoughts.find(x => x.id === a.id); t.content = t.content.replace('\n', '\n\n![Cover](photo:' + path + ')\n'); }
    return reply(JSON.stringify({ path, id: a.id || null }));
  }
  if (params.name === 'want_to_read') {
    const reading = wanted.filter(w => w.status === 'reading');
    const open = wanted.filter(w => w.status === 'want');
    const lately = open.filter(w => !w.section), rest = open.filter(w => w.section);
    const secs = [];
    if (lately.length) secs.push({ name: 'Added lately', books: lately });
    [...new Set(rest.map(w => w.section))].forEach(n => secs.push({ name: n, books: rest.filter(w => w.section === n) }));
    return reply(JSON.stringify({ reading, sections: secs }));
  }
  if (params.name === 'add_want_to_read') {
    const w = { id: 'w' + (wanted.length + 1), title: a.title, author: a.author || null, year: null, why: a.why || null, section: null, cover: a.cover || null, position: 0, added: '2026-12-11', status: 'want' };
    wanted.unshift(w);
    return reply(JSON.stringify({ id: w.id, added: true, title: w.title }));
  }
  if (params.name === 'drop_want_to_read') { wanted.find(w => w.id === a.id).status = a.undo || a.to_list ? 'want' : 'dropped'; return reply('ok'); }
  if (params.name === 'start_reading') {
    let w = a.id ? wanted.find(x => x.id === a.id) : null;
    const t = a.note_id ? thoughts.find(x => x.id === a.note_id) : null;
    if (w) w.status = 'reading';
    else { w = { id: 'w' + (wanted.length + 1), title: t ? t.metadata.title : a.title, author: t ? t.metadata.author : (a.author || null), year: null, why: null, section: null, cover: a.cover || null, position: 0, added: '2026-12-11', started: '2026-12-11', status: 'reading', note_id: t ? t.id : null }; wanted.unshift(w); }
    return reply(JSON.stringify({ id: w.id, title: w.title, again: !!w.note_id, moved: !!a.id }));
  }
  if (params.name === 'topic_vocabulary') return reply(JSON.stringify({ headings: {}, sides: {}, parents: {}, personal: {} }));
  return reply('[]');
}

async function setup(browser, viewport, opts = {}) {
  const ctx = await browser.newContext(Object.assign({ viewport }, opts));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(u => u.href.startsWith(MCP), async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const url = route.request().url();
    if (url.endsWith('/photos/sign')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ urls: Object.fromEntries((body.paths || []).map(p => [p, COVER])) }) });
    if (url.endsWith('/photos/upload')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path: '2026/12/22222222-2222-4222-8222-222222222222.jpg' }) });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(handle(body)) });
  });
  await page.route(/fonts\.(googleapis|gstatic)|jsdelivr/, r => r.abort());
  await ctx.addInitScript(() => localStorage.setItem('openbrain.accessKey', 'test-key'));
  await page.goto(PAGE);
  await page.waitForTimeout(1000);
  return { ctx, page, errors };
}

(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const results = [];
  const check = (label, ok, extra) => results.push({ label, ok, extra });
  const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png'), fullPage: false }); };

  for (const scheme of ['dark', 'light']) {
    fresh(); calls.length = 0;
    const { ctx, page, errors } = await setup(browser, { width: 1360, height: 900 }, { colorScheme: scheme });
    await page.evaluate(() => showMoreScreen());
    check(`${scheme}: Books is in More`, !!(await page.$('[data-go="books"]')));
    await page.click('[data-go="books"]');
    await page.waitForTimeout(200);
    const years = await page.$$eval('.book-year__name > span:first-child', e => e.map(x => x.textContent));
    check(`${scheme}: years newest first, then undated`, JSON.stringify(years) === JSON.stringify(['2026', '2025', 'When did you read these?']), years);
    const y26 = await page.$$eval('.book-year:first-of-type .book-row__title', e => e.map(x => x.textContent));
    check(`${scheme}: latest finished first`, JSON.stringify(y26) === JSON.stringify(['Determined', 'Other Minds']), y26);
    check(`${scheme}: year sums`, /2 books · 4\.5 stars on average/.test(await page.$eval('.book-year__sum', e => e.textContent)));
    const by = await page.$$eval('.book-row__by', e => e.map(x => x.textContent));
    check(`${scheme}: his own write-up names the book's author`, by.includes('David Wallace-Wells') && !by.includes('Stewart Morpurgo'), by);
    check(`${scheme}: Want to read tab counts the list`, /Want to read\s*2/.test(await page.$eval('[data-book-tab="want"]', e => e.textContent)));
    check(`${scheme}: the old tagged list note is not a book row`, !(await page.$$eval('.book-row__title', e => e.map(x => x.textContent))).includes('Books I want to read'));
    check(`${scheme}: links counted`, (await page.$$('.book-row__links')).length === 2);
    await shot(page, `books-${scheme}`);

    // the full list, best first, and by stars
    await page.click('[data-book-order="rating"]');
    await page.waitForTimeout(100);
    const bestT = await page.$$eval('.book-year .book-row__title', e => e.map(x => x.textContent));
    check(`${scheme}: Best first puts five stars on top`, bestT[0] === 'Other Minds' && bestT[1] === 'Determined', bestT);
    await page.click('[data-book-stars-filter="5"]');
    await page.waitForTimeout(100);
    check(`${scheme}: 5 stars shows only those`, JSON.stringify(await page.$$eval('.book-year:first-of-type .book-row__title', e => e.map(x => x.textContent))) === '["Other Minds"]');
    await shot(page, `books-best-${scheme}`);
    await page.click('[data-book-stars-filter="all"]');
    await page.click('[data-book-order="year"]');
    await page.waitForTimeout(100);

    // covers for the books with none
    check(`${scheme}: offers covers for the books without one`, /Find covers for 3 books/.test(await page.$eval('.book-coverall__go', e => e.textContent)));
    await page.click('.book-coverall__go');
    await page.waitForTimeout(800);
    check(`${scheme}: a picker for each, one after another`, (await page.$$('.book-coverall__one .book-pick')).length === 3);
    await shot(page, `books-covers-${scheme}`);
    await page.click(`[data-cover-book="${thoughts[1].id}"] .book-pick__one[data-cover="1"]`);
    await page.waitForTimeout(300);
    const kept = calls.find(c => c.name === 'keep_book_cover');
    check(`${scheme}: the picked cover is kept on that book`, kept && kept.args.id === thoughts[1].id && kept.args.url.endsWith('/2-L.jpg'), kept && kept.args);
    check(`${scheme}: and marked done`, !!(await page.$(`[data-cover-book="${thoughts[1].id}"].is-done`)));
    await page.click('.book-coverall__done');
    await page.waitForTimeout(150);

    // rate from the list
    await page.click('[data-book-stars="' + thoughts[2].id + '"] [data-star="3"]');
    await page.waitForTimeout(150);
    check(`${scheme}: a star rates the book`, calls.some(c => c.name === 'update_thought' && c.args.rating === 3 && c.args.id === thoughts[2].id));
    check(`${scheme}: three stars lit`, (await page.$$('[data-book-stars="' + thoughts[2].id + '"] .book-star.is-on')).length === 3);

    // date an old note
    await page.fill('[data-book-date="' + thoughts[3].id + '"]', '2024-05-01');
    await page.waitForTimeout(250);
    check(`${scheme}: setting a day moves it into its year`, (await page.$$eval('.book-year__name > span:first-child', e => e.map(x => x.textContent))).includes('2024'));

    check(`${scheme}: an old note's photo is its cover`, (await page.$$('.book-cover img[data-photo]')).length >= 1);
    // log a new one, by its barcode
    await page.click('.book-new');
    await page.click('.book-scan');
    await page.fill('.book-isbn', '978-0441013594');
    await page.click('.book-isbn-go');
    await page.waitForTimeout(150);
    check(`${scheme}: a misread ISBN is caught`, /not an ISBN/.test(await page.$eval('.book-scanbox__say', e => e.textContent)));
    await page.fill('.book-isbn', '978-0441013593');
    await page.click('.book-isbn-go');
    await page.waitForTimeout(300);
    check(`${scheme}: the barcode fills title and author`, await page.$eval('#bookTitle', e => e.value) === 'Dune' && await page.$eval('#bookAuthor', e => e.value) === 'Frank Herbert');
    check(`${scheme}: and shows the cover`, !!(await page.$('.book-log__cover:not([hidden]) img[data-photo]')));
    await page.click('.book-log [data-star="5"]');
    await page.fill('#bookNotes', 'The desert, and power.');
    await shot(page, `books-log-${scheme}`);
    await page.click('.book-log [type=submit]');
    await page.waitForTimeout(400);
    const log = calls.find(c => c.name === 'log_book');
    check(`${scheme}: with its cover and ISBN`, log && log.args.cover === '2026/12/11111111-1111-4111-8111-111111111111.jpg' && log.args.isbn === '9780441013593', log && log.args);
    check(`${scheme}: Log it sends the book`, log && log.args.title === 'Dune' && log.args.rating === 5 && log.args.author === 'Frank Herbert' && /desert/.test(log.args.notes) && /^\d{4}-\d{2}-\d{2}$/.test(log.args.finished_date), log);
    check(`${scheme}: it says what was logged`, /Logged "Dune"/.test(await page.$eval('.book-said', e => e.textContent).catch(() => '')));

    // open a book: stars, finished day, link
    await page.click('[data-book-open="' + thoughts[0].id + '"]');
    await page.waitForTimeout(300);
    check(`${scheme}: the note shows its stars`, (await page.$$('.book-strip .book-star.is-on')).length === 4);
    check(`${scheme}: and its finished day`, await page.$eval('.book-read [data-read-day]', e => e.value) === '2026-11-20');
    await shot(page, `book-note-${scheme}`);
    // a cover found from the note
    await page.click('#bookStripFind');
    await page.waitForTimeout(300);
    check(`${scheme}: Find a cover on the note shows editions`, (await page.$$('.book-strip__covers .book-pick__one')).length === 3);
    await shot(page, `book-note-covers-${scheme}`);
    await page.click('.book-strip__covers .book-pick__one[data-cover="0"]');
    await page.waitForTimeout(400);
    check(`${scheme}: kept on the open book`, calls.filter(c => c.name === 'keep_book_cover').pop().args.id === thoughts[0].id);
    // a new cover from the note
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bookStripCover')]);
    await chooser.setFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
    await page.waitForTimeout(600);
    const upd = calls.filter(c => c.name === 'update_thought' && c.args.content).pop();
    check(`${scheme}: a cover photo goes under the first line`, upd && /^Determined — Robert Sapolsky \(2023\)\n\n!\[Cover\]\(photo:2026\/12\/2222/.test(upd.args.content) && upd.args.content.includes('![Photo](photo:2026/11/d16b'), upd && upd.args.content);
    await page.click('#bookStripLink');
    await page.waitForTimeout(300);
    const pickerShown = await page.$eval('#linkPicker', e => getComputedStyle(e).display !== 'none').catch(() => false);
    check(`${scheme}: Link to a book or idea opens the picker`, pickerShown);
    if (pickerShown) {
      await page.fill('#linkPickerInput', 'Free will');
      await page.waitForTimeout(100);
      await page.click('.link-picker-item');
      await page.waitForTimeout(400);
      check(`${scheme}: linked to an idea`, calls.some(c => c.name === 'link_thoughts'));
      await shot(page, `book-linked-${scheme}`);
    }
    await page.evaluate(() => showBooksScreen());
    await page.waitForTimeout(150);
    check(`${scheme}: no page errors`, errors.length === 0, errors);
    await ctx.close();
  }

  // want to read
  for (const scheme of ['dark', 'light']) {
    fresh(); calls.length = 0;
    const { ctx, page, errors } = await setup(browser, { width: 1360, height: 900 }, { colorScheme: scheme });
    await page.evaluate(() => { localStorage.removeItem('ob.booksTab'); showBooksScreen(); });
    await page.waitForTimeout(300);
    await page.click('[data-book-tab="want"]');
    await page.waitForTimeout(300);
    const secs = await page.$$eval('.book-year__name > span:first-child', e => e.map(x => x.textContent));
    check(`${scheme}: want: Added lately first, then the old sections`, JSON.stringify(secs) === JSON.stringify(['Added lately', 'Mind, brain and science']), secs);
    check(`${scheme}: want: the reason shows`, /Recommended by Trisha/.test(await page.$eval('.want-row__why', e => e.textContent)));
    await shot(page, `want-${scheme}`);
    // add one
    await page.click('.want-new');
    await page.fill('#wantTitle', 'The Overstory');
    await page.fill('#wantAuthor', 'Richard Powers');
    await page.click('.want-findcover');
    await page.waitForTimeout(300);
    await page.click('.want-add__covers .book-pick__one[data-cover="1"]');
    await page.waitForTimeout(300);
    await page.fill('#wantWhy', 'Trees');
    await page.click('.want-add [type=submit]');
    await page.waitForTimeout(400);
    const add = calls.filter(c => c.name === 'add_want_to_read').pop();
    check(`${scheme}: want: Add it sends title, author, why and the cover`, add && add.args.title === 'The Overstory' && add.args.author === 'Richard Powers' && add.args.why === 'Trees' && /^2026\/12\/3333/.test(add.args.cover || ''), add && add.args);
    check(`${scheme}: want: the new one is listed`, (await page.$$eval('.want-row .book-row__title', e => e.map(x => x.textContent))).includes('The Overstory'));
    // find a cover for one on the list
    await page.click('[data-want-cover="w1"]');
    await page.waitForTimeout(300);
    await page.click('[data-want="w1"] .book-pick__one[data-cover="0"]');
    await page.waitForTimeout(300);
    const kc = calls.filter(c => c.name === 'keep_book_cover').pop();
    check(`${scheme}: want: a cover is kept on the list line`, kc && kc.args.wanted_id === 'w1' && !kc.args.id, kc && kc.args);
    // take off, then undo
    await page.click('[data-want-drop="w2"]');
    await page.waitForTimeout(300);
    check(`${scheme}: want: Take off removes it`, !(await page.$('[data-want="w2"]')));
    await page.click('.book-said button');
    await page.waitForTimeout(400);
    check(`${scheme}: want: Undo puts it back`, !!(await page.$('[data-want="w2"]')) && calls.some(c => c.name === 'drop_want_to_read' && c.args.undo));
    // finished it
    await page.click('[data-want-read="w2"]');
    await page.waitForTimeout(300);
    check(`${scheme}: want: Finished it opens Log a book filled in`, await page.$eval('#bookTitle', e => e.value) === 'Being You' && await page.$eval('#bookAuthor', e => e.value) === 'Anil Seth');
    check(`${scheme}: want: and switches to Read`, await page.$eval('[data-book-tab="read"]', e => e.getAttribute('aria-selected')) === 'true');
    await shot(page, `want-finished-${scheme}`);
    await page.click('.book-log [type=submit]');
    await page.waitForTimeout(300);
    const lg = calls.filter(c => c.name === 'log_book').pop();
    check(`${scheme}: want: Log it sends the list's cover`, lg && lg.args.title === 'Being You' && lg.args.cover === '2026/11/7837e8a5-6196-4cf1-89cc-cc979c509934.jpg', lg && lg.args);
    check(`${scheme}: want: no page errors`, errors.length === 0, errors);
    await ctx.close();
  }

  // reading now, older books, rereads (11 Dec 2026, evening)
  for (const scheme of ['dark', 'light']) {
    fresh(); calls.length = 0;
    wanted.push({ id: 'r1', title: 'Bee Speaker', author: 'Adrian Tchaikovsky', year: 2025, why: null, section: null, cover: null, position: 0, added: '2026-12-01', started: '2026-12-01', status: 'reading', note_id: null });
    thoughts.push(note(6, 'Children of Time', { author: 'Adrian Tchaikovsky', reads: ['2016', '2026-03-03'], rating: 5 }, 'Children of Time — Adrian Tchaikovsky'));
    thoughts.push(note(7, 'Dune', { author: 'Frank Herbert', reads: ['before'], rating: 4 }, 'Dune — Frank Herbert'));
    const { ctx, page, errors } = await setup(browser, { width: 1360, height: 900 }, { colorScheme: scheme });
    await page.evaluate(() => { localStorage.removeItem('ob.booksTab'); showBooksScreen(); });
    await page.waitForTimeout(400);
    check(`${scheme}: now: Reading now shows the book`, (await page.$$eval('.book-now__one .book-row__title', e => e.map(x => x.textContent))).join() === 'Bee Speaker');
    const yrs = await page.$$eval('.book-year__name > span:first-child', e => e.map(x => x.textContent));
    check(`${scheme}: now: a reread shows in both years, read-before after them`, yrs.includes('2016') && yrs.indexOf('Read before, no date') > yrs.indexOf('2016'), yrs);
    check(`${scheme}: now: the reread is marked`, (await page.$$eval('.book-row', e => e.filter(x => /Children of Time/.test(x.textContent) && /Read again/.test(x.textContent)).length)) === 1);
    check(`${scheme}: now: a guessed year says about`, (await page.$$eval('.book-row__date', e => e.map(x => x.textContent))).includes('about 2016'));
    const lead = await page.$eval('.books-screen .section-lead', e => e.textContent);
    check(`${scheme}: now: books counted once`, /^5 books read/.test(lead), lead);
    await shot(page, `now-${scheme}`);
    // an old note: a rough year
    await page.fill('[data-book-year="' + thoughts[3].id + '"]', '2012');
    await page.dispatchEvent('[data-book-year="' + thoughts[3].id + '"]', 'change');
    await page.waitForTimeout(300);
    check(`${scheme}: now: a rough year for an old note`, calls.some(c => c.name === 'update_thought' && JSON.stringify(c.args.reads) === '["2012"]') && (await page.$$eval('.book-year__name > span:first-child', e => e.map(x => x.textContent))).includes('2012'));
    // start a book from the camera button
    await page.click('.book-start');
    await page.waitForTimeout(150);
    check(`${scheme}: now: Start a book opens the form for reading`, await page.$eval('.book-log', e => e.dataset.mode) === 'reading' && await page.$eval('.book-log__done', e => e.hidden) && await page.$eval('.book-log__go', e => e.textContent) === 'Start reading');
    await page.fill('#bookTitle', 'Shroud');
    await page.fill('#bookAuthor', 'Adrian Tchaikovsky');
    await shot(page, `now-start-${scheme}`);
    await page.click('.book-log [type=submit]');
    await page.waitForTimeout(400);
    const st = calls.filter(c => c.name === 'start_reading').pop();
    check(`${scheme}: now: Start reading sends it`, st && st.args.title === 'Shroud' && st.args.author === 'Adrian Tchaikovsky', st && st.args);
    check(`${scheme}: now: and it shows under Reading now`, (await page.$$eval('.book-now__one .book-row__title', e => e.map(x => x.textContent))).includes('Shroud'));
    // Not now puts a new book back on the list
    await page.click('[data-reading-stop="r1"]');
    await page.waitForTimeout(300);
    check(`${scheme}: now: Not now puts it back on the list`, calls.some(c => c.name === 'drop_want_to_read' && c.args.id === 'r1' && c.args.to_list));
    // Finished it on a reading book: the log form, filled in
    await page.click('.book-now__one [data-reading-done]');
    await page.waitForTimeout(300);
    check(`${scheme}: now: Finished it fills the log form`, await page.$eval('#bookTitle', e => e.value) === 'Shroud' && await page.$eval('.book-log', e => e.dataset.mode) === 'done');
    // a rough year when logging
    await page.selectOption('#bookWhen', 'year');
    check(`${scheme}: now: About a year shows a year box`, await page.$eval('#bookYear', e => !e.hidden) && await page.$eval('#bookDay', e => e.hidden));
    await page.fill('#bookYear', '2019');
    await shot(page, `now-year-${scheme}`);
    await page.click('.book-log [type=submit]');
    await page.waitForTimeout(400);
    const lg = calls.filter(c => c.name === 'log_book').pop();
    check(`${scheme}: now: logs with the rough year`, lg && lg.args.finished_year === 2019 && !lg.args.finished_date, lg && lg.args);
    // read before, no date
    await page.click('.book-new');
    await page.fill('#bookTitle', 'Ruin');
    await page.selectOption('#bookWhen', 'before');
    await page.click('.book-log [type=submit]');
    await page.waitForTimeout(400);
    const lb = calls.filter(c => c.name === 'log_book').pop();
    check(`${scheme}: now: logs read before, no date`, lb && lb.args.read_before === true && !lb.args.finished_date && !lb.args.finished_year, lb && lb.args);
    // the note: its reads, Read it again, Reading it again now
    await page.click('[data-book-open="' + thoughts[6].id + '"]');
    await page.waitForTimeout(300);
    check(`${scheme}: now: the note lists both reads`, (await page.$$('.book-strip .book-read')).length === 2);
    await shot(page, `now-note-${scheme}`);
    await page.click('#bookStripAgain');
    await page.waitForTimeout(300);
    const up = calls.filter(c => c.name === 'update_thought' && c.args.reads).pop();
    check(`${scheme}: now: Read it again adds today`, up && up.args.reads.length === 3 && up.args.reads[0] === '2016', up && up.args);
    check(`${scheme}: now: and shows three`, (await page.$$('.book-strip .book-read')).length === 3);
    await page.click('.book-strip .book-read [data-read-x]');
    await page.waitForTimeout(300);
    const up2 = calls.filter(c => c.name === 'update_thought' && c.args.reads).pop();
    check(`${scheme}: now: × removes a read`, up2 && up2.args.reads.length === 2 && !up2.args.reads.includes('2016'), up2 && up2.args);
    await page.click('#bookStripReading');
    await page.waitForTimeout(300);
    check(`${scheme}: now: Reading it again now starts a reread`, calls.some(c => c.name === 'start_reading' && c.args.note_id === thoughts[6].id));
    check(`${scheme}: now: no page errors`, errors.length === 0, errors);
    await ctx.close();
  }

  // the phone
  fresh(); calls.length = 0;
  const { ctx, page, errors } = await setup(browser, { width: 390, height: 844 }, { colorScheme: 'dark', isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.evaluate(() => showBooksScreen());
  await page.waitForTimeout(200);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check('phone: nothing runs off the side', !overflow);
  const starSize = await page.$eval('.book-list .book-star', e => e.getBoundingClientRect().width);
  check('phone: stars are big enough to tap', starSize >= 32, starSize);
  await shot(page, 'books-phone');
  await page.click('.book-new');
  await page.fill('#bookTitle', 'Piranesi');
  await page.fill('#bookAuthor', 'Susanna Clarke');
  await page.click('.book-findcover');
  await page.waitForTimeout(300);
  await shot(page, 'books-log-covers-phone');
  await page.click('.book-log__covers .book-pick__one[data-cover="2"]');
  await page.waitForTimeout(300);
  const k = calls.filter(c => c.name === 'keep_book_cover').pop();
  check('phone: a cover found for a new book is kept without a note', k && !k.args.id && k.args.url.endsWith('/3-L.jpg'), k && k.args);
  check('phone: and shown in the form', !!(await page.$('.book-log__cover:not([hidden]) img[data-photo]')));
  await page.click('.book-log [type=submit]');
  await page.waitForTimeout(300);
  check('phone: Log it sends that cover', /^2026\/12\/3333/.test((calls.filter(c => c.name === 'log_book').pop() || { args: {} }).args.cover || ''));
  check('phone: no page errors', errors.length === 0, errors);
  await ctx.close();

  await browser.close();
  let bad = 0;
  results.forEach(r => { if (!r.ok) bad++; console.log((r.ok ? 'ok   ' : 'FAIL ') + r.label + (r.ok || r.extra === undefined ? '' : '  ' + JSON.stringify(r.extra))); });
  console.log(`${results.length - bad} passed, ${bad} failed`);
  process.exit(bad ? 1 : 0);
})();
