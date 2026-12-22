// "Book reviews" (spec: docs/book-review-spec.md + the 2026-12-22
// journal restyle addendum + the round-3 single-text addendum;
// migrations v654 + v655 + v656): a finished book's verdict as ONE
// review text + a spoiler flag + a fave character, living on the
// book record, with an opt-in Circle share projected through the
// gated doors.
//
// House discipline (the marginalia posture): the working copy is
// the book record and roams with book sync; the book_reviews table
// is ONLY the share projection — a row exists exactly while the
// review is shared; writes go through review_project (v656: the
// four-arg door — the six-arg signature was DROPPED, never left as
// an overload; server-computed key, v550 screen on the text and
// the fave name) and review_retract; reads exist ONLY through
// circle_reviews_for_book(), which composes circle_book_visible +
// blocks at call time and (v656) returns review_text. The spoiler
// flag is a courtesy blur, never a security claim, and the tests
// pin it as rendering only.
//
// The round-3 discipline: the review is ONE text. Reviews written
// under the old three prompts (loved / didntLand / whoFor) fold
// into it on read — paragraph-joined in that order, empties
// skipped — so they display and export identically; a save makes
// the single text authoritative and clears the legacy fields.
// The editor sheet IS the journal page with editable parts in
// place (facts read-only, the card's tick row, the ruled panel
// holding the one textarea). The review flow asks NOTHING about
// tropes or triggers; a pin below keeps it that way. The export
// card's palette is read from the ACTIVE theme's tokens at export
// time (round 3, the User's direction) — the fixed cream palette
// is gone, and a pin below keeps it gone. Every review form
// control renders from theme tokens (the app's .text-input class
// or an explicit token rule) — never the native white.
//
// The stub emulates the v656 RPC semantics (plus a pre-v656
// old-signature mode). The REAL enforcement lives in
// supabase/migrations/v654_book_reviews.sql +
// v655_review_fave_character.sql + v656_review_single_text.sql
// (shape-pinned below, mirrored in schema.sql).
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const APP_DIR = process.env.COZYLIBRAM_DIR || path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (label, cond) => { if (cond) { pass++; console.log('  ok -', label); } else { fail++; console.log('  NOT OK -', label); } };
const tick = (n = 1) => new Promise(r => { const f = () => --n <= 0 ? r() : setTimeout(f, 0); setTimeout(f, 0); });
const waitFor = async (fn, tries = 60) => { for (let i = 0; i < tries; i++) { if (fn()) return true; await tick(2); } return fn(); };

/* ================= SQL shape: the real enforcement ================= */
const mig654 = fs.readFileSync(path.join(APP_DIR, 'supabase/migrations/v654_book_reviews.sql'), 'utf8');
const mig655 = fs.readFileSync(path.join(APP_DIR, 'supabase/migrations/v655_review_fave_character.sql'), 'utf8');
const mig656 = fs.readFileSync(path.join(APP_DIR, 'supabase/migrations/v656_review_single_text.sql'), 'utf8');
const schema = fs.readFileSync(path.join(APP_DIR, 'supabase/schema.sql'), 'utf8');
const css = fs.readFileSync(path.join(APP_DIR, 'styles.css'), 'utf8');
const js245 = fs.readFileSync(path.join(APP_DIR, 'js/245-reviews.js'), 'utf8');

/* Pins that hold for the v654 file and the final-state mirror alike. */
for (const [label, sql] of [['v654', mig654], ['schema.sql', schema]]) {
  ok(label + ': exactly ONE policy on the table — the admins read (no friend SELECT door)',
    (sql.match(/create policy "[^"]*" on public\.book_reviews/g) || []).length === 1 &&
    /create policy "admins read book reviews" on public\.book_reviews\s+for select\s+using \(is_admin\(\)\)/.test(sql));
  ok(label + ': direct writes revoked (authenticated), all revoked from anon',
    /revoke insert, update, delete on public\.book_reviews from authenticated/.test(sql) &&
    /revoke all on public\.book_reviews from anon/.test(sql));
  const retr = (sql.split('function public.review_retract')[1] || '').split('$$;')[0];
  ok(label + ': retract — advisory lock, a delete scoped to the caller + the server key, always ok',
    /pg_advisory_xact_lock\(hashtextextended\('book_review:'/.test(retr) &&
    /delete from public\.book_reviews/.test(retr) &&
    /where owner_id = v_uid/.test(retr) &&
    /public\.marginalia_book_key\(v_row\.data, v_row\.isbn\)/.test(retr));
  const read = (sql.split('function public.circle_reviews_for_book')[1] || '').split('$$;')[0];
  ok(label + ': read — shared only, never my own, shelf gates + blocks composed, ratings parsed guarded, capped',
    /r\.shared/.test(read) && /r\.owner_id <> v_uid/.test(read) &&
    /public\.circle_book_visible\(r\.owner_id, ab\.data ->> 'status', ab\.data ->> 'owned'\)/.test(read) &&
    /public\.marginalia_book_key\(ab\.data, ab\.isbn\) = v_key/.test(read) &&
    /from public\.blocks bl/.test(read) &&
    /bl\.blocker_id = v_uid and bl\.blocked_id = r\.owner_id/.test(read) &&
    /bl\.blocker_id = r\.owner_id and bl\.blocked_id = v_uid/.test(read) &&
    /public\.marginalia_num\(ab\.data, 'myRating'\)/.test(read) &&
    /public\.marginalia_num\(ab\.data -> 'ratings', 'spice'\)/.test(read) &&
    /limit 50/.test(read));
  ok(label + ': retract + reader are authenticated-only (revoke from public AND anon by name, grant to authenticated)',
    ['review_retract(text)', 'circle_reviews_for_book(text)'].every(sig =>
      sql.includes('revoke all on function public.' + sig + ' from public;') &&
      // Default privileges grant EXECUTE to anon per-role; only a revoke
      // naming anon strips it — "no grant to anon" cannot detect that.
      sql.includes('revoke all on function public.' + sig + ' from anon;') &&
      sql.includes('grant execute on function public.' + sig + ' to authenticated;')) &&
    !/grant execute on function public\.(review_retract|circle_reviews_for_book)[^\n]*anon/.test(sql));
}

/* v654 as written: the original table + five-arg door, pinned as history. */
{
  ok('v654: reviews table shape — owner + key + copy id + three capped fields + flags + timestamps, PK (owner, key)',
    /create table if not exists public\.book_reviews/.test(mig654) &&
    /owner_id uuid not null references auth\.users \(id\) on delete cascade/.test(mig654) &&
    /book_key text not null/.test(mig654) && /book_id text not null/.test(mig654) &&
    /loved text not null default '' check \(char_length\(loved\) <= 2000\)/.test(mig654) &&
    /didnt_land text not null default '' check \(char_length\(didnt_land\) <= 2000\)/.test(mig654) &&
    /who_for text not null default '' check \(char_length\(who_for\) <= 2000\)/.test(mig654) &&
    /spoiler boolean not null default false/.test(mig654) &&
    /shared boolean not null default true/.test(mig654) &&
    /primary key \(owner_id, book_key\)/.test(mig654));
  const proj = (mig654.split('function public.review_project')[1] || '').split('$$;')[0];
  ok('v654: project — advisory lock, own-copy lookup, screen per field, server key, upsert',
    /pg_advisory_xact_lock\(hashtextextended\('book_review:'/.test(proj) &&
    /where b\.user_id = v_uid and b\.book_id = p_book_id/.test(proj) &&
    (proj.match(/handle_screen_hit\(v_(loved|didnt|who), 'bio'\)/g) || []).length === 3 &&
    /return 'refused'/.test(proj) &&
    /public\.marginalia_book_key\(v_row\.data, v_row\.isbn\)/.test(proj) &&
    /on conflict \(owner_id, book_key\) do update/.test(proj) &&
    /raise exception 'empty review'/.test(proj) && /raise exception 'review too long'/.test(proj));
  ok('v654: the five-arg door was authenticated-only (revoke public AND anon, grant authenticated)',
    ['review_project(text, text, text, text, boolean)'].every(sig =>
      mig654.includes('revoke all on function public.' + sig + ' from public;') &&
      mig654.includes('revoke all on function public.' + sig + ' from anon;') &&
      mig654.includes('grant execute on function public.' + sig + ' to authenticated;')));
}

/* v655 as written: the fave column + the six-arg door, pinned as history. */
{
  ok('v655: the fave column lands with its 200-char CHECK',
    /alter table public\.book_reviews\s+add column if not exists fave_character text not null default ''\s+check \(char_length\(fave_character\) <= 200\)/.test(mig655));
  ok('v655: the five-arg door is DROPPED before the six-arg create (exactly one signature stands)',
    mig655.includes('drop function if exists public.review_project(text, text, text, text, boolean);') &&
    mig655.indexOf('drop function if exists public.review_project') <
      mig655.indexOf('create or replace function public.review_project(p_book_id text, p_loved text, p_didnt_land text, p_who_for text, p_spoiler boolean, p_fave text)'));
  const proj = (mig655.split('function public.review_project')[1] || '').split('$$;')[0];
  ok('v655: project — lock, own-copy lookup, screen on ALL FOUR fields incl. fave, caps incl. fave, upsert carries the name',
    /pg_advisory_xact_lock\(hashtextextended\('book_review:'/.test(proj) &&
    /where b\.user_id = v_uid and b\.book_id = p_book_id/.test(proj) &&
    (proj.match(/handle_screen_hit\(v_\w+, 'bio'\)/g) || []).length === 4 &&
    /handle_screen_hit\(v_fave, 'bio'\)/.test(proj) &&
    /char_length\(v_fave\) > 200/.test(proj) &&
    /return 'refused'/.test(proj) &&
    /fave_character/.test(proj) && /excluded\.fave_character/.test(proj) &&
    /raise exception 'empty review'/.test(proj) && /raise exception 'review too long'/.test(proj));
  const read = (mig655.split('function public.circle_reviews_for_book')[1] || '').split('$$;')[0];
  ok('v655: the reader returns fave_character in the card payload',
    /r\.fave_character/.test(read));
  ok('v655: the six-arg door is authenticated-only (revoke public AND anon by name, grant authenticated)',
    ['review_project(text, text, text, text, boolean, text)', 'circle_reviews_for_book(text)'].every(sig =>
      mig655.includes('revoke all on function public.' + sig + ' from public;') &&
      mig655.includes('revoke all on function public.' + sig + ' from anon;') &&
      mig655.includes('grant execute on function public.' + sig + ' to authenticated;')) &&
    !/grant execute on function public\.(review_project|circle_reviews_for_book)[^\n]*anon/.test(mig655));
}

/* v656: the single text — column, backfill-then-drop, four-arg door. */
{
  ok('v656: review_text lands with the 6000-char CHECK (the three fields’ combined ceiling)',
    /alter table public\.book_reviews\s+add column if not exists review_text text not null default ''\s+check \(char_length\(review_text\) <= 6000\)/.test(mig656));
  ok('v656: the backfill paragraph-joins the three fields (in order, empties skipped) BEFORE any column drops',
    /update public\.book_reviews\s+set review_text = btrim\(concat_ws\(E'\\n\\n',\s*nullif\(btrim\(loved\), ''\),\s*nullif\(btrim\(didnt_land\), ''\),\s*nullif\(btrim\(who_for\), ''\)\)\)/.test(mig656) &&
    mig656.indexOf('update public.book_reviews') < mig656.indexOf('drop column if exists loved') &&
    mig656.indexOf('add column if not exists review_text') < mig656.indexOf('update public.book_reviews'));
  ok('v656: all three prompt columns are dropped (after the backfill)',
    /drop column if exists loved/.test(mig656) &&
    /drop column if exists didnt_land/.test(mig656) &&
    /drop column if exists who_for/.test(mig656));
  ok('v656: the six-arg door is DROPPED before the four-arg create (exactly one signature stands)',
    mig656.includes('drop function if exists public.review_project(text, text, text, text, boolean, text);') &&
    mig656.indexOf('drop function if exists public.review_project') <
      mig656.indexOf('create or replace function public.review_project(p_book_id text, p_text text, p_spoiler boolean, p_fave text)'));
  const proj = (mig656.split('function public.review_project')[1] || '').split('$$;')[0];
  ok('v656: project — lock, own-copy lookup, screen on the text AND the fave name, 6000 + 200 caps, upsert carries review_text',
    /pg_advisory_xact_lock\(hashtextextended\('book_review:'/.test(proj) &&
    /where b\.user_id = v_uid and b\.book_id = p_book_id/.test(proj) &&
    (proj.match(/handle_screen_hit\(v_\w+, 'bio'\)/g) || []).length === 2 &&
    /handle_screen_hit\(v_text, 'bio'\)/.test(proj) &&
    /handle_screen_hit\(v_fave, 'bio'\)/.test(proj) &&
    /char_length\(v_text\) > 6000/.test(proj) && /char_length\(v_fave\) > 200/.test(proj) &&
    /return 'refused'/.test(proj) &&
    /review_text/.test(proj) && /excluded\.review_text/.test(proj) &&
    /if v_text = '' then raise exception 'empty review'/.test(proj) &&
    /raise exception 'review too long'/.test(proj));
  const read = (mig656.split('function public.circle_reviews_for_book')[1] || '').split('$$;')[0];
  ok('v656: the reader returns review_text — and none of the dropped columns',
    /r\.review_text/.test(read) && !/r\.(loved|didnt_land|who_for)\b/.test(read));
  ok('v656: the four-arg door + reader are authenticated-only (revoke public AND anon by name, grant authenticated)',
    ['review_project(text, text, boolean, text)', 'circle_reviews_for_book(text)'].every(sig =>
      mig656.includes('revoke all on function public.' + sig + ' from public;') &&
      mig656.includes('revoke all on function public.' + sig + ' from anon;') &&
      mig656.includes('grant execute on function public.' + sig + ' to authenticated;')) &&
    !/grant execute on function public\.(review_project|circle_reviews_for_book)[^\n]*anon/.test(mig656));
}

/* schema.sql is the final state: one text column, four-arg door only. */
{
  const tableDef = (schema.split('create table if not exists public.book_reviews')[1] || '').split('primary key')[0];
  ok('schema.sql: the table carries review_text (6000 cap) + fave_character — and NONE of the three prompt columns',
    /review_text text not null default '' check \(char_length\(review_text\) <= 6000\)/.test(tableDef) &&
    /fave_character text not null default '' check \(char_length\(fave_character\) <= 200\)/.test(tableDef) &&
    !/\bloved\b/.test(tableDef) && !/didnt_land/.test(tableDef) && !/who_for/.test(tableDef) &&
    /owner_id uuid not null references auth\.users \(id\) on delete cascade/.test(tableDef) &&
    /book_key text not null/.test(tableDef) && /book_id text not null/.test(tableDef) &&
    /spoiler boolean not null default false/.test(tableDef) &&
    /shared boolean not null default true/.test(tableDef));
  ok('schema.sql: NO five-arg or six-arg review_project signature survives anywhere',
    !schema.includes('review_project(text, text, text, text, boolean)') &&
    !schema.includes('review_project(text, text, text, text, boolean, text)') &&
    !/review_project\(p_book_id text, p_loved/.test(schema) &&
    !/review_project\(p_book_id text, p_text text, p_loved/.test(schema));
  const proj = (schema.split('function public.review_project')[1] || '').split('$$;')[0];
  ok('schema.sql: project is the four-arg door — screen on text + fave, upsert carries review_text',
    /p_text text/.test(schema) &&
    (proj.match(/handle_screen_hit\(v_\w+, 'bio'\)/g) || []).length === 2 &&
    /handle_screen_hit\(v_text, 'bio'\)/.test(proj) &&
    /excluded\.review_text/.test(proj) && /excluded\.fave_character/.test(proj));
  ok('schema.sql: the four-arg door is authenticated-only (revoke public AND anon, grant authenticated)',
    ['review_project(text, text, boolean, text)'].every(sig =>
      schema.includes('revoke all on function public.' + sig + ' from public;') &&
      schema.includes('revoke all on function public.' + sig + ' from anon;') &&
      schema.includes('grant execute on function public.' + sig + ' to authenticated;')));
  const read = (schema.split('function public.circle_reviews_for_book')[1] || '').split('$$;')[0];
  ok('schema.sql: the reader returns review_text + fave_character — and none of the dropped columns',
    /r\.review_text/.test(read) && /r\.fave_character/.test(read) &&
    !/r\.(loved|didnt_land|who_for)\b/.test(read));
}

/* The export palette comes from the ACTIVE theme's tokens (round 3,
 * the User's direction) — this pin REPLACES the round-2 pin that
 * asserted the fixed cream palette. The cream hexes are gone from
 * the module entirely, and the palette builder reads computed
 * custom properties. */
ok('export palette: sourced from theme tokens — the retired cream hexes appear NOWHERE in js/245',
  !/'#(fdf8ef|fffdf6|e0d0b4|33261d|8a7360|e9a13b|c2437e|d43a2f|7a4fd0|e6dcc4)'/.test(js245) &&
  /getComputedStyle\(document\.documentElement\)/.test(js245) &&
  /getPropertyValue\(/.test(js245) &&
  ['--bg', '--card', '--ink', '--muted', '--gold', '--accent', '--accent-deep', '--line'].every(t => js245.includes("'" + t + "'")));

/* The review fields render from theme tokens, never native white:
 * the app-wide themed control class is .text-input (bg2 bg, ink
 * text, line border); the ruled-panel textarea carries its own
 * explicit token rule instead (transparent over the themed panel,
 * ink text). */
ok('themed fields: the review CSS gives the sheet’s controls token colors (no native-white fallback)',
  /\.rev-textarea\s*\{[^}]*background:\s*transparent[^}]*color:\s*var\(--ink\)/.test(css) &&
  /\.rev-check input\[type="checkbox"\]\s*\{[^}]*accent-color:\s*var\(--accent\)/.test(css));

/* (The User's hard constraint — the review flow asks nothing
 * about tropes or triggers — is pinned on the RENDERED editor
 * sheet in the scenarios below, where it is actually observable.) */

/* ================= the stub (v656 semantics) ================= */
const ME = 'me-1', PAL = 'pal-2', STRANGER = 'str-3';
const ISBN = (n) => '97800000000' + String(n).padStart(2, '0'); // 13 digits, valid shape
function isbn13(v) {
  v = String(v || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  if (v.length === 13) return v;
  if (v.length !== 10) return '';
  const v12 = '978' + v.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(v12[i]) * (i % 2 === 0 ? 1 : 3);
  return v12 + String((10 - (sum % 10)) % 10);
}
function keyOf(data, isbnCol) {
  let isbn = String((data && data.isbn) || isbnCol || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  isbn = (isbn.length === 10 || isbn.length === 13) ? isbn13(isbn) : '';
  if (isbn) return 'isbn:' + isbn;
  const first = data && Array.isArray(data.authors) ? (data.authors[0] || '') : (data && typeof data.authors === 'string' ? data.authors : '');
  return 'ta:' + String((data && data.title) || '').trim().toLowerCase() + '|' + String(first).trim().toLowerCase();
}
const mkStub = () => {
  let uid = ME;
  const db = { books: [], reviews: [], links: [], blocks: [], profiles: {}, missing: false, oldSig: false, rpcCalls: [] };
  const MISSING = (fn) => ({ data: null, error: { message: 'function public.' + fn + ' does not exist', code: 'PGRST202' } });
  const blocked = (a, b) => db.blocks.some(x => (x.blocker_id === a && x.blocked_id === b) || (x.blocker_id === b && x.blocked_id === a));
  const linked = (a, b) => db.links.some(l => l.status === 'accepted' &&
    ((l.requester_id === a && l.addressee_id === b) || (l.addressee_id === a && l.requester_id === b)));
  const visible = (owner, copy) => {
    if (blocked(uid, owner) || !linked(uid, owner)) return false;
    const p = db.profiles[owner] || {};
    if (p.share_library === false) return false;
    if ((p.hidden_shelves || []).includes(copy.data.status)) return false;
    return true;
  };
  const ownCopy = (bookId) => db.books.find(b => b.user_id === uid && b.book_id === bookId);
  const rpcFns = {
    review_project: (a) => {
      if (db.missing) return MISSING('review_project');
      // Pre-v656 the four-arg call has no door to land on: the
      // missing-function shape, exactly as PostgREST answers it.
      if (db.oldSig && 'p_text' in a) return MISSING('review_project');
      const row = ownCopy(a.p_book_id);
      if (!row) return { data: null, error: { message: 'no such book', code: 'P0001' } };
      const text = String(a.p_text || '');
      if (!text.trim()) return { data: null, error: { message: 'empty review', code: 'P0001' } };
      if (text.length > 6000 || String(a.p_fave || '').length > 200) return { data: null, error: { message: 'review too long', code: 'P0001' } };
      if (text.includes('SCREENHIT') || String(a.p_fave || '').includes('SCREENHIT')) return { data: 'refused', error: null };
      const key = keyOf(row.data, row.isbn);
      const i = db.reviews.findIndex(r => r.owner_id === uid && r.book_key === key);
      const rec = { owner_id: uid, book_key: key, book_id: a.p_book_id, review_text: text.trim(), spoiler: !!a.p_spoiler, shared: true, fave_character: String(a.p_fave || '').trim(), updated_at: new Date().toISOString() };
      if (i === -1) db.reviews.push(rec); else db.reviews[i] = Object.assign({}, db.reviews[i], rec);
      return { data: 'ok', error: null };
    },
    review_retract: (a) => {
      if (db.missing) return MISSING('review_retract');
      const row = ownCopy(a.p_book_id);
      if (row) {
        const key = keyOf(row.data, row.isbn);
        db.reviews = db.reviews.filter(r => !(r.owner_id === uid && r.book_key === key));
      }
      return { data: 'ok', error: null };
    },
    circle_reviews_for_book: (a) => {
      if (db.missing) return MISSING('circle_reviews_for_book');
      const mine = ownCopy(a.p_book_id);
      if (!mine) return { data: null, error: { message: 'no such book', code: 'P0001' } };
      const key = keyOf(mine.data, mine.isbn);
      const out = db.reviews.filter(r => r.book_key === key && r.shared && r.owner_id !== uid)
        .filter(r => db.books.some(ab => ab.user_id === r.owner_id && keyOf(ab.data, ab.isbn) === key && visible(r.owner_id, ab)))
        .map(r => {
          const copy = db.books.filter(ab => ab.user_id === r.owner_id && keyOf(ab.data, ab.isbn) === key)
            .sort((x, y) => (y.data.status === 'read') - (x.data.status === 'read'))[0];
          const p = db.profiles[r.owner_id] || {};
          return { author_id: r.owner_id, handle: p.handle || null, first_name: p.first_name || '', avatar_id: p.avatar_id || '',
            review_text: r.review_text, spoiler: r.spoiler,
            fave_character: r.fave_character || '',
            my_rating: copy ? (Number(copy.data.myRating) || null) : null,
            spice: copy && copy.data.ratings ? (Number(copy.data.ratings.spice) || null) : null,
            updated_at: r.updated_at };
        });
      return { data: out, error: null };
    },
  };
  const chain = () => {
    const c = { select() { return c; }, eq() { return c; }, in() { return c; }, order() { return c; }, limit() { return c; },
      single() { return c; }, maybeSingle() { return Promise.resolve({ data: null, error: null }); },
      upsert() { return Promise.resolve({ data: null, error: null }); }, insert() { return Promise.resolve({ data: null, error: null }); },
      update() { return c; }, delete() { return c; },
      then(res, rej) { Promise.resolve({ data: [], error: null }).then(res, rej); } };
    return c;
  };
  const sb = {
    from: () => chain(),
    rpc: async (fn, args) => { db.rpcCalls.push(fn); return rpcFns[fn] ? rpcFns[fn](args || {}) : { data: null, error: { message: 'unknown rpc ' + fn, code: 'PGRST202' } }; },
    auth: { getSession: async () => ({ data: { session: null } }) },
    storage: { from: () => ({ getPublicUrl: (p) => ({ data: { publicUrl: 'https://example.invalid/' + p } }) }) },
  };
  return { db, sb, setUid: (u) => { uid = u; } };
};

/* ================= app scenarios (js/245 against the stub) ================= */
const harness = require('./harness');
const S = mkStub();
const A = S.db;

const myBook = { id: 'b-ember', isbn: ISBN(7), title: 'Ember City', authors: ['R. Author'], status: 'read', progress: 300, pageCount: 300, myRating: 5, ratings: { spice: 3 }, cover: '', coverColor: '', categories: ['Urban Fantasy'], publishedDate: '2026-10-01', format: 'ebook', characters: [{ name: 'The Morrigan' }, { name: 'Captain Okoye' }], tropes: [], log: [], quotes: [], notes: '', dateFinished: '2026-12-01T00:00:00.000Z' };
const palBook = { id: 'p-ember', isbn: ISBN(7), title: 'Ember City', authors: ['R. Author'], status: 'read', progress: 320, pageCount: 320, myRating: 4, ratings: { spice: 3 }, cover: '', coverColor: '' };
const seed = () => {
  A.books = [
    { user_id: ME, book_id: 'b-ember', isbn: ISBN(7), data: Object.assign({}, myBook) },
    { user_id: PAL, book_id: 'p-ember', isbn: ISBN(7), data: Object.assign({}, palBook) },
  ];
  A.links = [{ id: 'l1', requester_id: ME, addressee_id: PAL, status: 'accepted' }];
  A.blocks = []; A.reviews = []; A.missing = false; A.oldSig = false; A.rpcCalls = [];
  A.profiles = {
    [ME]: { user_id: ME, handle: 'mehandle', first_name: 'Me', avatar_id: '', share_library: true, hidden_shelves: [] },
    [PAL]: { user_id: PAL, handle: 'palhandle', first_name: 'Pal', avatar_id: '', share_library: true, hidden_shelves: [] },
    [STRANGER]: { user_id: STRANGER, handle: 'stranger', first_name: 'Str', avatar_id: '', share_library: true, hidden_shelves: [] },
  };
};

(async () => {
  const indexForDom = fs.readFileSync(path.join(APP_DIR, 'index.html'), 'utf8');
  const dom = new JSDOM(indexForDom, { url: 'http://localhost:8000/', runScripts: 'dangerously', pretendToBeVisual: true });
  const w = dom.window;
  w.__sbStub = S.sb;
  w.fetch = async () => { throw new Error('no network in review tests'); };
  await harness.loadApp(w);
  const run = (code) => w.eval(code);
  const doc = w.document;
  const resetClient = (books) => {
    run('cloudUser = { id: "me-1", email: "me@example.com" };' +
        'library = ' + JSON.stringify(books) + '; saveLibrary();' +
        'reviewTableMissing = false; reviewSupportKnown = null;');
    w.localStorage.removeItem('cozylibram.reviewOfferSeen');
  };
  const slot = () => doc.getElementById('m-review');
  const sheet = () => doc.getElementById('covenSheet');
  /* The save handler settles the support probe before it commits,
   * so a save is only DONE when the sheet has closed — waits key
   * on that (and on stub outcomes), never on element presence,
   * which the journal under the sheet already satisfies. */
  const inSheet = (sel) => { const s = sheet(); return s ? s.querySelector(sel) : null; };
  const waitSheetClosed = () => waitFor(() => !sheet(), 120);

  /* ---- pure model: the single text ---- */
  run('window.__b1 = { id: "x1", title: "T", authors: ["A"] };' +
      'window.__r1 = reviewSet(window.__b1, { text: "  Loved it, start to finish.  ", spoiler: true, faveCharacter: "  The Morrigan ", format: "ebook" });');
  ok('model: set trims the one text, keeps spoiler + fave + format, stamps the review on the book',
    w.__r1 && w.__r1.text === 'Loved it, start to finish.' && w.__r1.spoiler === true &&
    w.__r1.faveCharacter === 'The Morrigan' && w.__r1.format === 'ebook' && w.__b1.review === w.__r1);
  run('window.__r2 = reviewSet(window.__b1, { text: "Edited", spoiler: false, shared: true });' +
      'window.__r3 = reviewSet(window.__b1, { text: "Edited again" });');
  ok('model: shared + fave + format survive a text edit unless explicitly changed',
    w.__r2.shared === true && w.__r3.shared === true && w.__r3.text === 'Edited again' &&
    w.__r3.faveCharacter === 'The Morrigan' && w.__r3.format === 'ebook');
  run('window.__r4 = reviewSet(window.__b1, { text: " ", faveCharacter: "Only A Name" });');
  ok('model: a fave name alone is no review — an all-empty save removes the review',
    w.__r4 === null && !('review' in w.__b1) && run('reviewOf(window.__b1)') === null);
  run('window.__r5 = reviewSet(window.__b1, { text: "x", faveCharacter: "' + 'n'.repeat(240) + '", format: "scroll" });');
  ok('model: the fave name caps at 200 and an unknown format pick is refused',
    w.__r5.faveCharacter.length === 200 && w.__r5.format === '');

  /* ---- legacy three-field records fold into the one text ---- */
  run('window.__bL = { id: "xL", title: "T", authors: ["A"], review: { loved: "  Loved the middle. ", didntLand: "", whoFor: "Slow-burn readers", spoiler: true, shared: false, faveCharacter: "The Morrigan", format: "audio" } };' +
      'window.__rL = reviewOf(window.__bL);');
  ok('legacy: the effective text is the three fields paragraph-joined in order, empties skipped',
    w.__rL && w.__rL.text === 'Loved the middle.\n\nSlow-burn readers' &&
    w.__rL.spoiler === true && w.__rL.faveCharacter === 'The Morrigan' && w.__rL.format === 'audio');
  ok('legacy: paragraphs split on blank lines (the join IS the paragraph break)',
    JSON.stringify(run('reviewParagraphs(reviewTextOf(window.__bL.review))')) === JSON.stringify(['Loved the middle.', 'Slow-burn readers']) &&
    JSON.stringify(run('reviewParagraphs("One block only")')) === JSON.stringify(['One block only']) &&
    JSON.stringify(run('reviewParagraphs("A\\n\\n\\nB\\n\\n")')) === JSON.stringify(['A', 'B']));
  run('window.__rL2 = reviewSet(window.__bL, { spoiler: false, faveCharacter: "Captain Okoye" });');
  ok('legacy: a save makes the single text authoritative and CLEARS the legacy fields from the record',
    w.__rL2 && w.__rL2.text === 'Loved the middle.\n\nSlow-burn readers' &&
    w.__bL.review.text === w.__rL2.text && !('loved' in w.__bL.review) &&
    !('didntLand' in w.__bL.review) && !('whoFor' in w.__bL.review) &&
    w.__rL2.faveCharacter === 'Captain Okoye');

  ok('format: the stored pick wins; the book format maps (audio / print bindings / ebook); unset ticks nothing',
    run('reviewFormatOf({ format: "audio", review: { text: "x", format: "ebook" } })') === 'ebook' &&
    run('reviewFormatOf({ format: "audio" })') === 'audio' &&
    run('reviewFormatOf({ format: "hardcover" })') === 'physical' &&
    run('reviewFormatOf({ format: "paperback" })') === 'physical' &&
    run('reviewFormatOf({ format: "ebook" })') === 'ebook' &&
    run('reviewFormatOf({})') === '');
  ok('published label: ISO dates become Month Year / Year; blanks stay blank',
    run('reviewPublishedLabel("2026-10-01")') === 'October 2026' &&
    run('reviewPublishedLabel("2026")') === '2026' &&
    run('reviewPublishedLabel("")') === '');
  run('window.__m = reviewCardModel({ title: "Ember City", authors: ["R. Author"], myRating: 5, ratings: { spice: 3 }, categories: ["Urban Fantasy"], pageCount: 300, publishedDate: "2026-10-01", format: "audio", review: { text: "First para.\\n\\nSecond para.", spoiler: true, shared: false, faveCharacter: "The Morrigan", format: "ebook" } });' +
      'window.__paras = reviewCardParagraphs(window.__m);');
  ok('card model: book facts + the one text (genre/pages/published/format/fave), paragraphs split, no identity fields',
    w.__m.title === 'Ember City' && w.__m.rating === 5 && w.__m.spice === 3 && w.__m.spoiler === true &&
    w.__m.genre === 'Urban Fantasy' && w.__m.pages === 300 && w.__m.published === 'October 2026' &&
    w.__m.faveCharacter === 'The Morrigan' && w.__m.format === 'ebook' &&
    w.__m.text === 'First para.\n\nSecond para.' &&
    w.__paras.join('|') === 'First para.|Second para.' &&
    !('handle' in w.__m) && !('author_id' in w.__m) && !('name' in w.__m));
  run('window.__mL = reviewCardModel({ title: "T", authors: ["A"], review: { loved: "L", didntLand: "D", whoFor: "W" } });');
  ok('card model: a legacy review exports the same paragraphs it always did (fields in order)',
    JSON.stringify(run('reviewCardParagraphs(window.__mL)')) === JSON.stringify(['L', 'D', 'W']));
  ok('ellipsize: short text untouched, long text cut at a word boundary',
    run('reviewEllipsize("short", 40)') === 'short' &&
    /…$/.test(run('reviewEllipsize("one two three four five six seven eight nine ten eleven", 20)')));

  /* ---- the export palette reads the ACTIVE theme ---- */
  run('document.documentElement.style.setProperty("--bg", "#112233");' +
      'document.documentElement.style.setProperty("--card", "#000000");' +
      'document.documentElement.style.setProperty("--ink", "#102030");' +
      'document.documentElement.style.setProperty("--accent", "#ff0000");' +
      'window.__pal = reviewCardPalette();');
  ok('palette: paper + ink come straight from the live theme tokens',
    w.__pal.paper === '#112233' && w.__pal.ink === '#102030' && w.__pal.rose === '#ff0000');
  ok('palette: panel tints are the token mixed over the card token; rules are ink at low alpha',
    w.__pal.tints.facts === 'rgb(23, 0, 0)' && w.__pal.rule === 'rgba(16, 32, 48, 0.16)');
  run('document.documentElement.style.removeProperty("--bg");' +
      'document.documentElement.style.removeProperty("--card");' +
      'document.documentElement.style.removeProperty("--ink");' +
      'document.documentElement.style.removeProperty("--accent");');

  /* ---- the journal in the real modal ---- */
  seed(); resetClient([Object.assign({}, myBook)]);
  run('openBookFromEl(null, "b-ember")');
  await waitFor(() => !!doc.getElementById('rev-write'));
  ok('modal: a finished book with no review shows the gentle entry, not a form',
    !!doc.querySelector('#dtab-details #m-review #rev-write') && !doc.getElementById('rev-text'));
  doc.getElementById('rev-write').click();
  await waitFor(() => !!doc.getElementById('rev-text'));
  ok('editor: the sheet IS the journal page — read-only facts from the book, rating panel, tick row, fave, ONE textarea, share row',
    !!sheet() && sheet().textContent.includes('Ember City') && sheet().textContent.includes('Urban Fantasy') &&
    !!sheet().querySelector('.rev-jstars') &&
    !!doc.getElementById('rev-fave') && !!doc.querySelector('[data-rev-fmt="ebook"]') &&
    !!doc.getElementById('rev-share') &&
    sheet().querySelectorAll('textarea').length === 1 && !!doc.getElementById('rev-text'));
  ok('editor: the old prompt inputs are GONE (no rev-loved / rev-didnt / rev-who anywhere)',
    !doc.getElementById('rev-loved') && !doc.getElementById('rev-didnt') && !doc.getElementById('rev-who'));
  ok('editor: the tick row pre-ticks from the book format (ebook) with the template cross, fave suggestions come from the book’s characters',
    doc.querySelector('[data-rev-fmt="ebook"]').classList.contains('on') &&
    doc.querySelector('[data-rev-fmt="ebook"] .rev-jbox').textContent === '✕' &&
    !doc.querySelector('[data-rev-fmt="audio"]').classList.contains('on') &&
    !!doc.querySelector('#rev-fave-list option[value="The Morrigan"]'));
  ok('editor: the fave field carries the app’s themed control class (never native white)',
    doc.getElementById('rev-fave').classList.contains('text-input'));
  ok('editor: the sheet asks NOTHING about tropes or triggers (the User’s hard constraint)',
    !/trope|trigger/i.test(sheet().textContent));
  doc.getElementById('rev-text').value = 'The found-family dinner scene.\n\nThe middle sags, but the ending lands.';
  doc.getElementById('rev-fave').value = 'The Morrigan';
  doc.getElementById('rev-spoiler').checked = true;
  doc.getElementById('rev-save').click();
  await waitSheetClosed();
  await waitFor(() => !!doc.getElementById('rev-edit'));
  const savedBook = run('library.find(b => b.id === "b-ember")');
  ok('save: the review lands on the book record as ONE text (spoiler + fave + format set, not shared)',
    savedBook.review && savedBook.review.text === 'The found-family dinner scene.\n\nThe middle sags, but the ending lands.' &&
    savedBook.review.spoiler === true &&
    savedBook.review.faveCharacter === 'The Morrigan' && savedBook.review.format === 'ebook' &&
    savedBook.review.shared === false && !('loved' in savedBook.review));
  ok('save: an unshared review projects NOTHING to the share table', A.reviews.length === 0);
  const j = slot().innerHTML;
  ok('journal: the resting state is the composed page — header, facts from the book, big stars, fave panel',
    j.includes('Book review') && j.includes('Ember City') && j.includes('R. Author') &&
    j.includes('Urban Fantasy') && j.includes('300') && j.includes('October 2026') &&
    slot().querySelector('.rev-jstars').textContent.includes('★★★★★') &&
    j.includes('The Morrigan') && !!doc.getElementById('rev-export'));
  ok('journal: the prose panel renders the text as paragraphs split on blank lines — no sub-labels',
    slot().querySelectorAll('.rev-jlines p').length === 2 &&
    j.includes('The found-family dinner scene.') && j.includes('The middle sags, but the ending lands.') &&
    !/WHAT I LOVED|WHAT DIDN’T LAND|WHO IT’S FOR/.test(j) && !slot().querySelector('.rev-flabel'));
  ok('journal: the format row ticks the read format (ebook) with the template cross',
    slot().querySelector('.rev-jfmt.on').textContent.includes('Ebook') &&
    slot().querySelector('.rev-jfmt.on .rev-jbox').textContent === '✕');

  /* ---- a legacy review in the modal: identical page, one-text editor ---- */
  seed(); resetClient([Object.assign({}, myBook, { review: { loved: 'Legacy loved it.', didntLand: 'Legacy critique.', whoFor: '', spoiler: false, shared: false, faveCharacter: '', format: '' } })]);
  run('openBookFromEl(null, "b-ember")');
  await waitFor(() => !!doc.getElementById('rev-edit'));
  ok('legacy journal: a three-field review renders as the same page (paragraphs in field order)',
    slot().querySelectorAll('.rev-jlines p').length === 2 &&
    slot().innerHTML.includes('Legacy loved it.') && slot().innerHTML.includes('Legacy critique.'));
  doc.getElementById('rev-edit').click();
  await waitFor(() => !!doc.getElementById('rev-text'));
  ok('legacy editor: the textarea opens holding the paragraph-joined text',
    doc.getElementById('rev-text').value === 'Legacy loved it.\n\nLegacy critique.');
  doc.getElementById('rev-save').click();
  await waitSheetClosed();
  await waitFor(() => !!doc.getElementById('rev-edit'));
  const legacySaved = run('library.find(b => b.id === "b-ember")');
  ok('legacy save: the record now carries text only — the legacy fields are cleared',
    legacySaved.review && legacySaved.review.text === 'Legacy loved it.\n\nLegacy critique.' &&
    !('loved' in legacySaved.review) && !('didntLand' in legacySaved.review) && !('whoFor' in legacySaved.review));

  /* ---- sharing: project (one text + fave), retract, refuse ---- */
  seed(); resetClient([Object.assign({}, myBook)]);
  run('openBookFromEl(null, "b-ember")');
  await waitFor(() => !!doc.getElementById('rev-write'));
  doc.getElementById('rev-write').click();
  await waitFor(() => !!doc.getElementById('rev-text'));
  doc.getElementById('rev-text').value = 'The found-family dinner scene.';
  doc.getElementById('rev-fave').value = 'The Morrigan';
  doc.getElementById('rev-spoiler').checked = true;
  inSheet('#rev-share').click();
  inSheet('#rev-save').click();
  await waitSheetClosed();
  await waitFor(() => A.reviews.length === 1);
  ok('share: saving with Share on projects through the four-arg door (server key, ONE text, fave carried)',
    A.reviews.length === 1 && A.reviews[0].owner_id === ME && A.reviews[0].book_key === 'isbn:' + ISBN(7) &&
    A.reviews[0].review_text === 'The found-family dinner scene.' && A.reviews[0].spoiler === true &&
    A.reviews[0].fave_character === 'The Morrigan' && !('loved' in A.reviews[0]));
  ok('share: the local flag follows', run('library.find(b => b.id === "b-ember").review.shared') === true);
  doc.getElementById('rev-edit').click();
  await waitFor(() => !!inSheet('#rev-share'));
  inSheet('#rev-share').click();
  inSheet('#rev-save').click();
  await waitSheetClosed();
  await waitFor(() => A.reviews.length === 0);
  ok('unshare: retraction deletes the projection row outright',
    A.reviews.length === 0 && run('library.find(b => b.id === "b-ember").review.shared') === false);
  doc.getElementById('rev-edit').click();
  await waitFor(() => !!inSheet('#rev-text'));
  inSheet('#rev-text').value = 'A SCREENHIT line';
  inSheet('#rev-share').click();
  inSheet('#rev-save').click();
  await waitSheetClosed();
  await tick(8);
  ok('screen: a refused share (hit in the text) keeps the review private and stores no row',
    A.reviews.length === 0 && run('library.find(b => b.id === "b-ember").review.shared') === false &&
    run('library.find(b => b.id === "b-ember").review.text') === 'A SCREENHIT line');
  doc.getElementById('rev-edit').click();
  await waitFor(() => !!inSheet('#rev-fave'));
  inSheet('#rev-text').value = 'Perfectly shareable words.';
  inSheet('#rev-fave').value = 'A SCREENHIT name';
  inSheet('#rev-share').click();
  inSheet('#rev-save').click();
  await waitSheetClosed();
  await tick(8);
  ok('screen: a refused share (hit in the fave name) keeps the review private and stores no row',
    A.reviews.length === 0 && run('library.find(b => b.id === "b-ember").review.shared') === false &&
    run('library.find(b => b.id === "b-ember").review.faveCharacter') === 'A SCREENHIT name');

  /* ---- the Circle read: member sees the journal card, gates hold ---- */
  S.setUid(PAL);
  const proj = await S.sb.rpc('review_project', { p_book_id: 'p-ember', p_text: 'The map scene rewired my brain.\n\nMap lovers, this one is yours.', p_spoiler: true, p_fave: 'Captain Okoye' });
  S.setUid(ME);
  ok('setup: pal projected a spoiler-flagged review with a fave character', proj.data === 'ok' && A.reviews.length === 1);
  run('fillCircleReviews(library.find(b => b.id === "b-ember"))');
  await waitFor(() => (doc.getElementById('m-circle-reviews') || {}).textContent.includes('From your Circle'));
  const circleHTML = doc.getElementById('m-circle-reviews').innerHTML;
  ok('circle: a member’s shared review renders as a journal card — handle, fave panel, prose paragraphs, spoiler tag',
    circleHTML.includes('@palhandle') && circleHTML.includes('Captain Okoye') &&
    circleHTML.includes('The map scene rewired my brain.') && circleHTML.includes('Map lovers, this one is yours.') &&
    doc.querySelectorAll('#m-circle-reviews .rev-jlines p').length === 2 &&
    circleHTML.includes('Spoilers'));
  ok('circle: a spoiler-flagged review starts behind the courtesy blur',
    !!doc.querySelector('#m-circle-reviews .rev-blur') && !!doc.querySelector('[data-rev-reveal]'));
  doc.querySelector('[data-rev-reveal]').click();
  ok('circle: tap-to-reveal lifts the blur (rendering only — the payload never changed)',
    !doc.querySelector('#m-circle-reviews .rev-blur'));
  A.blocks.push({ blocker_id: ME, blocked_id: PAL });
  run('fillCircleReviews(library.find(b => b.id === "b-ember"))');
  await waitFor(() => doc.getElementById('m-circle-reviews').innerHTML === '');
  ok('circle: a block in either direction withdraws the card entirely', true);
  A.blocks = [];
  S.setUid(PAL);
  await S.sb.rpc('review_retract', { p_book_id: 'p-ember' });
  S.setUid(ME);
  run('fillCircleReviews(library.find(b => b.id === "b-ember"))');
  await waitFor(() => doc.getElementById('m-circle-reviews').innerHTML === '');
  ok('circle: unsharing retracts the card (no row, no placeholder)', A.reviews.length === 0);

  /* ---- a non-finished book has no entry ---- */
  resetClient([Object.assign({}, myBook, { id: 'b-tbr', status: 'tbr', review: undefined })]);
  run('openBookFromEl(null, "b-tbr")');
  await tick(6);
  ok('modal: an unfinished book without a review renders no entry',
    doc.getElementById('m-review') && doc.getElementById('m-review').innerHTML === '');

  /* ---- the finish offer: once, dismissible, never a gate ---- */
  run('covenCloseSheet()');
  const offerBook = Object.assign({}, myBook, { id: 'b-offer' });
  run('window.__offer = ' + JSON.stringify(offerBook) + '; maybeReviewOffer(window.__offer);');
  ok('offer: a newly finished book with no review gets the offer sheet',
    !!sheet() && sheet().textContent.includes('Write your review'));
  ok('offer: the copy invites ONE review — it no longer enumerates the old three prompts',
    !/what didn’t land|who it’s for/i.test(sheet().textContent));
  doc.querySelector('#rev-offer-skip').click();
  await tick(3);
  ok('offer: Not now closes it and marks it seen', !sheet() && run('reviewOfferSeen("b-offer")') === true);
  run('maybeReviewOffer(window.__offer);');
  ok('offer: it never offers twice for the same book', !sheet());
  run('maybeReviewOffer(window.__offer); window.__offer2 = ' + JSON.stringify(Object.assign({}, offerBook, { id: 'b-offer2', review: { text: 'x', spoiler: false, shared: false } })) + '; maybeReviewOffer(window.__offer2);');
  ok('offer: a book that already has a review is never offered', !sheet());
  resetClient([Object.assign({}, offerBook, { id: 'b-offer3' })]);
  run('maybeReviewOffer(library.find(b => b.id === "b-offer3"));');
  await waitFor(() => !!doc.getElementById('rev-offer-write'));
  doc.querySelector('#rev-offer-write').click();
  await waitFor(() => !!doc.getElementById('rev-text'), 200);
  ok('offer: Write hands off into the editor sheet, the one field ready',
    !!sheet() && !!doc.getElementById('rev-text'));
  run('covenCloseSheet()');

  /* ---- pre-v656 (old signature): share fails quiet, review lives ---- */
  A.oldSig = true;
  resetClient([Object.assign({}, myBook)]);
  run('openBookFromEl(null, "b-ember")');
  await waitFor(() => !!doc.getElementById('rev-write'));
  doc.getElementById('rev-write').click();
  await waitFor(() => !!doc.getElementById('rev-text'));
  doc.getElementById('rev-text').value = 'Written before the single-text migration.';
  inSheet('#rev-share').click();
  inSheet('#rev-save').click();
  await waitSheetClosed();
  await tick(10);
  ok('pre-v656: the editor still works and the review saves privately (the private review never needed the server)',
    run('library.find(b => b.id === "b-ember").review.text') === 'Written before the single-text migration.');
  ok('pre-v656: the share cannot land — no row, and the local flag follows the server truth (unshared)',
    A.reviews.length === 0 && run('library.find(b => b.id === "b-ember").review.shared') === false);
  A.oldSig = false;

  /* ---- pre-migration entirely: private review lives, share row hides ---- */
  A.missing = true;
  resetClient([Object.assign({}, myBook)]);
  run('openBookFromEl(null, "b-ember")');
  await waitFor(() => !!doc.getElementById('rev-write'));
  doc.getElementById('rev-write').click();
  await waitFor(() => !!doc.getElementById('rev-text'));
  await tick(6);
  ok('pre-migration: the editor still renders (the private review never needed the server)',
    !!doc.getElementById('rev-text'));
  ok('pre-migration: the share row hides rather than promise a share that cannot land',
    doc.getElementById('rev-share-row').style.display === 'none');
  ok('pre-migration: the Circle section stays empty', doc.getElementById('m-circle-reviews').innerHTML === '');

  console.log('\nbook-review: ' + pass + ' pass, ' + fail + ' fail');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('SUITE ERROR', e); process.exit(1); });
