// Library growth tests: books added per month / quarter / year in
// Chronicles, keyed on dateAdded (the collection growing, not reading).
const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost:8000/', runScripts: 'dangerously' });
const window = dom.window;
window.fetch = async () => { throw new Error('no network in librarygrowth tests'); };

require('./harness').loadApp(window);

// The growth panel lives in the stats detail explorer, behind the dashboard.
window.eval(`statsMode = 'detail';`);

let pass = 0, fail = 0;
const ok = (name, cond) => { cond ? pass++ : fail++; console.log((cond ? 'PASS' : 'FAIL') + ' - ' + name); };
const q = (s) => window.document.querySelector(s);
const qa = (s, root) => Array.from((root || window.document).querySelectorAll(s));
const runInWindow = (js) => {
  const s = window.document.createElement('script');
  s.textContent = js;
  window.document.body.appendChild(s);
};

// Fixture dates sit at local midnight on the 15th (or today, when the 15th
// hasn't happened yet this month): never in the future, and midnight local
// parses back to the same local date, so buckets can't drift.
const seed = () => runInWindow(`(function(){
  localStorage.clear();
  localStorage.setItem('spicyshelves.animation', 'off');
  library.length = 0;
  growthGran = 'month';
  genreGran = 'quarter';
  const md = (back) => { const d = new Date(); d.setDate(Math.min(15, d.getDate())); d.setMonth(d.getMonth() - back); d.setHours(0, 0, 0, 0); return d.toISOString(); };
  const M = (id, added, extra) => Object.assign({ id, isbn: '', title: 'Book ' + id, authors: ['A'], cover: '',
    description: '', pageCount: 300, publishedDate: '', categories: [], publicRating: null,
    ratingsCount: 0, status: 'tbr', ratings: {}, axes: [], myRating: 0, tropes: [],
    progress: 0, log: [], dateAdded: added, dateFinished: null, notes: '' }, extra);
  const books = [
    M('a1', md(0)), M('a2', md(0), { status: 'reading' }), M('a3', md(0), { status: 'read' }),
    M('b1', md(2)), M('b2', md(2)),
    M('c1', md(5)),
    M('old', md(13)),                       // outside the 12-month window, inside the wider ones
    M('gone', null),                        // missing dateAdded
    M('blank', ''),                         // empty dateAdded
    M('garbled', 'not-a-date'),             // unparseable dateAdded
    M('future', new Date(Date.now() + 30 * 864e5).toISOString()), // not yet arrived
  ];
  books.forEach(b => { if (b.dateAdded === null) delete b.dateAdded; library.push(b); });
})();`);

seed();
runInWindow(`renderStats();`);

// 1. the panel and its own granularity switcher render; month is the default
ok('growth switcher renders', !!q('#growth-gran'));
ok('month active by default', q('#growth-gran button[data-g="month"]').classList.contains('active'));
ok('growth panel sits after genre evolution', (() => {
  const subs = qa('.stat-sub').map(e => e.textContent);
  const gi = subs.findIndex(t => t.includes('Genre evolution'));
  const li = subs.findIndex(t => t.includes('Library growth'));
  return gi >= 0 && li > gi;
})());

// 2. month rows: three non-empty buckets, chronological, every status counted
const rows = qa('.grow-row');
ok('three non-empty month rows', rows.length === 3);
ok('row counts are 1, 2, 3 oldest to newest',
  JSON.stringify(rows.map(r => parseInt(r.querySelector('.grow-n').textContent, 10))) === '[1,2,3]');

// 3. month labels match the fixture months (Mon ’YY), computed from the
// same relative dates the seed used — so a run in January exercises the
// Dec/Jan year-boundary labelling too.
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const lblFor = (back) => { const d = new Date(); d.setMonth(d.getMonth() - back); return MONTHS_SHORT[d.getMonth()] + ' ’' + String(d.getFullYear()).slice(2); };
ok('month labels correct', JSON.stringify(rows.map(r => r.querySelector('.grow-lbl').textContent)) ===
  JSON.stringify([lblFor(5), lblFor(2), lblFor(0)]));

// 4. bars scale to the fullest month
ok('bars scale to the max bucket', (() => {
  const w = rows.map(r => parseFloat(r.querySelector('.grow-seg').style.width));
  return Math.abs(w[2] - 100) < 0.2 && Math.abs(w[0] - 100 / 3) < 0.2;
})());

// 5. summary line: total equals the bars' total, cozy window framing
const growthText = (() => {
  const head = qa('.stat-sub').find(e => e.textContent.includes('Library growth'));
  return head.parentElement.textContent;
})();
const barTotal = rows.reduce((s, r) => s + parseInt(r.querySelector('.grow-n').textContent, 10), 0);
ok('summary total matches the bars', barTotal === 6 && growthText.includes('grew by 6 books'));
ok('summary names the twelve-month window', growthText.includes('in the last twelve months'));

// 6. bucketing core, called directly: missing/blank/garbled/future
// arrivals are never counted; each granularity's window is honest about
// its span (the 13-months-ago book joins the wider windows only).
const totals = window.eval(`(function(){
  const out = {};
  ['month', 'quarter', 'year'].forEach(g => {
    const r = growthCounts(g);
    out[g] = Object.values(r.counts).reduce((s, n) => s + n, 0);
    out[g + 'Keys'] = r.keys.length;
  });
  return out;
})()`);
ok('month window: 12 keys, 6 counted', totals.monthKeys === 12 && totals.month === 6);
ok('quarter window: 8 keys, 7 counted (13-month-old book inside)', totals.quarterKeys === 8 && totals.quarter === 7);
ok('year window: 6 keys, 7 counted', totals.yearKeys === 6 && totals.year === 7);

// 7. year boundary: Dec 15 of one year and Jan 15 of the next are
// different buckets. The pair sits two years back so both dates are
// always in the past and always inside the six-year window.
const Y = new Date().getFullYear();
runInWindow(`(function(){
  library.length = 0;
  const M = (id, added) => ({ id, title: 'B ' + id, authors: ['A'], categories: [], status: 'tbr',
    ratings: {}, myRating: 0, log: [], dateAdded: added, dateFinished: null });
  const jan = new Date(${Y - 1}, 0, 15); jan.setHours(0, 0, 0, 0);
  const dec = new Date(${Y - 2}, 11, 15); dec.setHours(0, 0, 0, 0);
  library.push(M('dec', dec.toISOString()), M('jan', jan.toISOString()));
})();`);
const yr = window.eval(`growthCounts('year')`);
ok('Dec/Jan across the boundary split by year',
  yr.counts[String(Y - 2)] === 1 && yr.counts[String(Y - 1)] === 1 &&
  Object.values(yr.counts).reduce((s, n) => s + n, 0) === 2);
const mo = window.eval(`growthCounts('month')`);
ok('Dec/Jan month keys differ whenever both are in the month window', (() => {
  const decK = (Y - 2) + '-12', janK = (Y - 1) + '-01';
  if (!(decK in mo.counts) || !(janK in mo.counts)) return decK !== janK;
  return mo.counts[decK] === 1 && mo.counts[janK] === 1;
})());

// 8. rendered year view: two rows labelled by the plain years
runInWindow(`growthGran = 'year'; renderStats();`);
const yrows = qa('.grow-row');
ok('year view shows two rows', yrows.length === 2);
ok('year labels are the plain years',
  JSON.stringify(yrows.map(r => r.querySelector('.grow-lbl').textContent)) ===
  JSON.stringify([String(Y - 2), String(Y - 1)]));

// 9. quarter labels follow the genre-evolution shape (main seed spans
// five months, so at least two quarters always have arrivals)
seed();
runInWindow(`growthGran = 'quarter'; renderStats();`);
const qrows = qa('.grow-row');
ok('quarter view renders rows', qrows.length >= 2);
ok('quarter labels look like quarters',
  qrows.every(r => /^Q[1-4] ’\d\d$/.test(r.querySelector('.grow-lbl').textContent)));

// 10. the growth toggle is its own state: switching it leaves genreGran alone
seed();
runInWindow(`renderStats();`);
q('#growth-gran button[data-g="year"]').click();
ok('growth toggle switches growthGran', window.eval(`growthGran`) === 'year');
ok('genreGran untouched by the growth toggle', window.eval(`genreGran`) === 'quarter');

// 11. sparse data gates gently, like the neighbouring panel
runInWindow(`(function(){
  library.length = 0;
  const d = new Date(); d.setHours(0, 0, 0, 0);
  library.push({ id: 'solo', title: 'Solo', authors: ['A'], categories: [], status: 'tbr',
    ratings: {}, myRating: 0, log: [], dateAdded: d.toISOString(), dateFinished: null });
  growthGran = 'month';
})();`);
runInWindow(`renderStats();`);
ok('single-month library shows the gate note', /at least two months/.test(window.document.body.textContent));
ok('gate renders no bars', qa('.grow-row').length === 0);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
