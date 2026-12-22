'use strict';

/* ---------------- Book reviews (spec: docs/book-review-spec.md) ----
 * A finished book's verdict: ONE review text — plus an author-set
 * spoiler flag and a fave character. The shape:
 *
 * - THE WORKING COPY IS THE BOOK RECORD. The review lives on the
 *   book object (book.review) and roams with ordinary book sync,
 *   like the rating, the spice and the DNF reason already do —
 *   offline-first, editable anywhere, and entirely independent of
 *   the share migration existing.
 * - THE SHARE IS A PROJECTION. supabase/migrations/v654's
 *   book_reviews table holds only the Circle-facing copy, written
 *   and withdrawn through review_project / review_retract (the
 *   server computes the book key from the author's own copy and
 *   screens the text before it can reach other readers). Circle
 *   members read through circle_reviews_for_book() ONLY — the
 *   gated reader that composes the shelf gates at call time. A
 *   row exists exactly while the review is shared.
 * - THE SPOILER FLAG IS A COURTESY GATE, not a security gate (the
 *   migration header says the same): a shared review's text is in
 *   the reader's payload, so the flag renders it blurred behind a
 *   tap-to-reveal — it prevents accidental reading, nothing more.
 * - PRE-MIGRATION THE SHARE SURFACES FAIL QUIET: the error shapes
 *   latch a module-level "unsupported" flag and the share row and
 *   the Circle section simply never render — the private review
 *   editor is unaffected (it never needed the server).
 * - THE EXPORT CARD IS ANONYMOUS by decision: the canvas card
 *   (the js/170 share system, the shared cardFooter) carries no
 *   name and no handle. The in-Circle card shows the reviewer's
 *   handle — that is what Circle is for.
 *
 * Restyle (journal template, addendum 2026-12-22): the review's
 * resting state is a composed journal page in the BookTok
 * reading-journal shape — cover + facts panel, big-star rating
 * panel, format ticks, a Fave Character panel, and the review
 * text as prose on ruled lines — not a form. The facts (genre,
 * pages, published) are pulled from the book's own metadata and
 * the format ticks from its format field: the review flow asks
 * NOTHING beyond the review itself — no tropes, no triggers,
 * ever (the User's hard constraint). faveCharacter joins the
 * review with this restyle; its share path is migration v655.
 *
 * Round 3 (single text, addendum 2026-12-22): the journal page
 * always printed the review as one prose piece, so the three
 * prompts (loved / didn't land / who it's for) are gone — the
 * review IS one text now, in the editor, on the record, and in
 * the projection (migration v656: review_text, the four-arg
 * review_project). Reviews written under the prompts fold in on
 * read: reviewTextOf paragraph-joins the legacy fields in order
 * (empties skipped), so they display and export identically; a
 * save makes the single text authoritative and clears the
 * legacy fields from the record. The editor sheet is the journal
 * page itself with editable parts in place — the card's fields,
 * in the card's order. The export card's palette is read from
 * the ACTIVE theme's tokens at export time (reviewCardPalette);
 * the fixed cream palette is retired.
 */

/* ES MODULE (ES-modules migration, bridge-everything pass): this file is
   a real ES module — loaded via <script type="module"> in index.html.
   Its public surface is exported in place and republished on window by
   the compatibility bridge at the bottom of this file, so classic
   scripts keep resolving the same globals. See
   docs/es-modules-migration-plan.md (§3–§4) for the pattern. */

export const REVIEW_FIELD_MAX = 2000; // legacy per-field cap (rounds 1–2 records)
export const REVIEW_TEXT_MAX = 6000;  // the one text's cap: the three fields' combined ceiling
export const REVIEW_FAVE_MAX = 200;
/* The journal's three format buckets. The book record's own
 * format field is finer-grained (hardcover/paperback/physical/
 * ebook/audio — js/000); reviewFormatOf maps it onto these. */
export const REVIEW_FORMATS = ['audio', 'physical', 'ebook'];
export const REVIEW_OFFER_KEY = 'cozylibram.reviewOfferSeen';
export let reviewTableMissing = false;  // book_reviews pre-migration
export let reviewSupportKnown = null;   // probe cache: true / false / null

export function reviewLog() {
  if (window.AppLog && AppLog.info) AppLog.info.apply(AppLog, ['[reviews]'].concat([].slice.call(arguments)));
}
export function reviewRpcMissingErr(e) {
  if (!e) return false;
  const msg = String((e && e.message) || e || '');
  const code = String((e && e.code) || '');
  return /(review_project|review_retract|circle_reviews_for_book|book_reviews)/i.test(msg) &&
    (code === 'PGRST202' || code === '42883' || code === '42P01' || code === 'PGRST204' || code === 'PGRST205' ||
     /schema cache|does not exist|not found/i.test(msg));
}
export function reviewLatchIfMissing(e) {
  if (reviewRpcMissingErr(e)) { reviewTableMissing = true; reviewSupportKnown = false; return true; }
  return false;
}

/* Support probe: the reader RPC is the feature's footprint. A
 * 'no such book' answer means the door exists (the probe names a
 * book id the caller cannot own); only the missing-function shapes
 * mean the migration has not landed. */
export async function reviewSupported() {
  if (reviewTableMissing) return false;
  if (reviewSupportKnown !== null) return reviewSupportKnown;
  try {
    const sb = await cloudClient();
    if (!sb || typeof cloudUser === 'undefined' || !cloudUser) return false;
    const r = await sb.rpc('circle_reviews_for_book', { p_book_id: '__review_probe__' });
    if (r.error) {
      if (reviewLatchIfMissing(r.error)) return false;
      reviewSupportKnown = true; // any other answer means the door exists
      return true;
    }
    reviewSupportKnown = true;
    return true;
  } catch (e) {
    if (reviewLatchIfMissing(e)) return false;
    reviewLog('support probe threw', e);
    return false;
  }
}

/* ---------- the review model (pure) ---------- */

/* The review's one text, from a raw record of either generation.
 * Round-3 records carry `text`; records written under the three
 * prompts carry loved / didntLand / whoFor instead, and their
 * effective text is those fields paragraph-joined in that order
 * (empties skipped) — exactly how the journal page and the export
 * card always printed them, so a legacy review reads identically
 * before and after the fold. */
export function reviewTextOf(r) {
  if (!r || typeof r !== 'object') return '';
  const own = String(r.text || '').trim();
  if (own) return own;
  return [r.loved, r.didntLand, r.whoFor]
    .map(v => String(v || '').trim()).filter(Boolean).join('\n\n');
}
/* The normalized review on a book, or null. Storage shape on the
 * book record: { text, spoiler, shared, faveCharacter, format,
 * updatedAt } — every field optional in the wild, so reads
 * normalize rather than trust. Legacy three-field records read
 * through reviewTextOf (above). */
export function reviewOf(book) {
  const r = book && book.review;
  if (!r || typeof r !== 'object') return null;
  const out = {
    text: reviewTextOf(r),
    spoiler: !!r.spoiler,
    shared: !!r.shared,
    faveCharacter: String(r.faveCharacter || '').trim(),
    format: REVIEW_FORMATS.includes(r.format) ? r.format : '',
    updatedAt: r.updatedAt || null,
  };
  return reviewExists(out) ? out : null;
}
/* A review exists when its text is non-empty — an empty review
 * is no review (the spec's existence rule). */
export function reviewExists(r) {
  return !!(r && r.text);
}
/* The prose paragraphs of a review text: split on blank lines.
 * A paragraph's own single line breaks fold to spaces, so the
 * canvas card (whose fillText cannot break lines) and the HTML
 * page (which collapses them anyway) agree on the text. */
export function reviewParagraphs(text) {
  return String(text || '').split(/\n\s*\n/)
    .map(s => s.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
}
/* Write a review onto the book (or remove it, when the text is
 * empty). The record is rebuilt from the single text alone —
 * a save therefore clears any legacy prompt fields the record
 * still carried: from the first round-3 save on, `text` is the
 * only text the record holds. The shared flag is preserved
 * across edits unless the caller passes it — a shared review
 * stays shared when its text is edited, and the projection sync
 * below pushes the new text. A caller that passes no text at all
 * (a fave- or flag-only edit) keeps the record's effective text,
 * legacy fold included. */
export function reviewSet(book, fields) {
  if (!book || !fields) return null;
  const prev = book.review && typeof book.review === 'object' ? book.review : {};
  const next = {
    text: ('text' in fields) ? String(fields.text || '').trim() : reviewTextOf(prev),
    spoiler: !!fields.spoiler,
    shared: ('shared' in fields) ? !!fields.shared : !!prev.shared,
    /* The fave name and the format pick ride along like the
     * shared flag: preserved across edits unless the caller
     * passes them. Existence still turns on the text alone
     * (reviewExists) — a name or a format with no review text
     * is not a review. */
    faveCharacter: ('faveCharacter' in fields)
      ? String(fields.faveCharacter || '').trim().slice(0, REVIEW_FAVE_MAX)
      : String(prev.faveCharacter || '').trim(),
    format: ('format' in fields)
      ? (REVIEW_FORMATS.includes(fields.format) ? fields.format : '')
      : (REVIEW_FORMATS.includes(prev.format) ? prev.format : ''),
    updatedAt: new Date().toISOString(),
  };
  if (!reviewExists(next)) { delete book.review; return null; }
  book.review = next;
  return next;
}

/* ---------- the projection doors ---------- */

async function reviewRpc(fn, args) {
  const sb = await cloudClient();
  if (!sb || typeof cloudUser === 'undefined' || !cloudUser) return { error: new Error('signed out') };
  const r = await sb.rpc(fn, args);
  if (r.error) reviewLatchIfMissing(r.error);
  return r;
}
/* Push the local review into the share table. Answers 'ok',
 * 'refused' (the server screen — the share cannot stand, the
 * private review is untouched), or null (offline / signed out /
 * pre-migration: the share stays local-only until a later sync). */
export async function reviewProject(book) {
  const r = reviewOf(book);
  if (!r) return null;
  try {
    const res = await reviewRpc('review_project', {
      p_book_id: book.id, p_text: r.text,
      p_spoiler: r.spoiler, p_fave: r.faveCharacter,
    });
    if (res.error) { reviewLog('project failed:', res.error.message || res.error); return null; }
    return res.data === 'refused' ? 'refused' : 'ok';
  } catch (e) { reviewLog('project threw', e); return null; }
}
/* Withdraw the projection (unshare, or the review was deleted).
 * Always best-effort: retraction is a delete server-side, and a
 * failed call is retried by the next sync below. */
export async function reviewRetract(book) {
  if (!book || !book.id) return false;
  try {
    const res = await reviewRpc('review_retract', { p_book_id: book.id });
    if (res.error) { reviewLog('retract failed:', res.error.message || res.error); return false; }
    return true;
  } catch (e) { reviewLog('retract threw', e); return false; }
}
/* Reconcile the projection with the local truth: shared reviews
 * are (re)projected with their current text, unshared or deleted
 * reviews are retracted. Runs after every save and at modal open,
 * so an edit made offline — or a title change that moved the
 * book's key — heals at the next opportunity instead of stranding
 * the projection under a stale key. */
export async function reviewSyncProjection(book) {
  if (!book || typeof cloudUser === 'undefined' || !cloudUser) return;
  if (!(await reviewSupported())) return;
  const r = reviewOf(book);
  if (r && r.shared) {
    const res = await reviewProject(book);
    if (res === 'refused') {
      // The screen refused text that was shared before (the screen
      // itself may have grown teeth): the share cannot stand, so
      // the local flag follows the server truth.
      r.shared = false;
      book.review = r;
      try { saveLibrary(); } catch (e) {}
      await reviewRetract(book);
    }
  } else {
    await reviewRetract(book);
  }
}
/* The Circle's shared reviews for one of my books, through the
 * gated reader. Null on any failure (the section stays empty). */
export async function circleReviewsFetch(book) {
  if (!book || !book.id) return null;
  try {
    const res = await reviewRpc('circle_reviews_for_book', { p_book_id: book.id });
    if (res.error) { reviewLog('circle fetch failed:', res.error.message || res.error); return null; }
    return Array.isArray(res.data) ? res.data : [];
  } catch (e) { reviewLog('circle fetch threw', e); return null; }
}

/* ---------- the journal page (pure renders) ---------- */

/* The format the journal ticks: the review's own stored pick
 * wins; before any pick exists, derive from the book's format
 * field (js/000's five bindings collapse onto the journal's
 * three). An unset book format ticks NOTHING — the app never
 * guesses a format (js/000's posture), and the record carries no
 * other format signal to derive from. */
export function reviewFormatOf(book) {
  const r = book && book.review;
  if (r && REVIEW_FORMATS.includes(r.format)) return r.format;
  const f = (book && book.format) || '';
  if (f === 'audio') return 'audio';
  if (f === 'ebook') return 'ebook';
  if (f === 'hardcover' || f === 'paperback' || f === 'physical') return 'physical';
  return '';
}

/* Published label for the facts panel: ISO-ish dates become
 * "October 2026" / "2026"; anything else the record carries is
 * shown as written (trimmed). '' when the book has no date. */
export function reviewPublishedLabel(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = /^(\d{4})(?:-(\d{2}))?(?:-\d{2})?/.exec(s);
  if (m) {
    const months = ['January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'];
    const mo = m[2] ? months[parseInt(m[2], 10) - 1] : '';
    return mo ? mo + ' ' + m[1] : m[1];
  }
  return s.slice(0, 40);
}

/* The facts the journal panels print, all pulled from the book's
 * own metadata — the review flow never asks for any of this. */
export function reviewFacts(book) {
  if (!book) return { title: '', authors: '', genre: '', pages: 0, published: '', rating: 0, spice: 0 };
  const genres = (typeof bookGenres === 'function') ? bookGenres(book) : [];
  return {
    title: String(book.title || 'Untitled'),
    authors: (book.authors || []).join(', ') || 'Unknown author',
    genre: genres[0] || '',
    pages: Number(book.pageCount) || 0,
    published: reviewPublishedLabel(book.publishedDate),
    rating: Number(book.myRating) || 0,
    spice: Number((book.ratings || {}).spice) || 0,
  };
}

/* Big template-style stars: filled in gold, the rest as outlines. */
export function reviewStarsHTML(rating) {
  const n = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  return '★'.repeat(n) + '<span class="off">' + '★'.repeat(5 - n) + '</span>';
}

/* The facts panel rows (Title / Author / Genre / Pages /
 * Published) — a row exists only when the book has the value. */
function reviewFactsHTML(f) {
  const row = (label, value) => value
    ? '<div class="rev-jfact"><b>' + label + ':</b> <span>' + esc(value) + '</span></div>' : '';
  return '<div class="rev-jpanel rev-jfacts">' +
    row('Title', f.title) + row('Author', f.authors) + row('Genre', f.genre) +
    row('Pages', f.pages ? String(f.pages) : '') + row('Published', f.published) + '</div>';
}

/* The format tick row: three boxes, the read format marked with
 * the template's red cross. */
function reviewFormatHTML(fmt) {
  const box = (key, label) => {
    const meta = (typeof FORMAT_META !== 'undefined' && FORMAT_META[key]) || { ic: 'physical' };
    const on = fmt === key;
    return '<div class="rev-jfmt' + (on ? ' on' : '') + '">' + icon(meta.ic) +
      '<span>' + label + '</span>' +
      '<span class="rev-jbox">' + (on ? '✕' : '') + '</span></div>';
  };
  return '<div class="rev-jpanel rev-jfmt-panel"><div class="rev-jfmt-row">' +
    box('audio', 'Audio') + box('physical', 'Physical') + box('ebook', 'Ebook') + '</div></div>';
}

/* The ruled prose panel: the review's text as ONE flowing piece,
 * paragraph by paragraph. No sub-labels: the journal page doesn't
 * have any. */
function reviewProseHTML(paragraphs, extraCls, label) {
  return '<div class="rev-jpanel rev-jprose"><div class="rev-jlabel">' + (label || 'My review') + '</div>' +
    '<div class="rev-jlines' + (extraCls || '') + '">' +
    paragraphs.map(t => '<p>' + esc(t) + '</p>').join('') + '</div></div>';
}

/* The owner's journal card: the review's resting state in the
 * modal. Display only — editing lives in the editor sheet. */
export function reviewJournalHTML(book) {
  const r = reviewOf(book);
  if (!r) return '';
  const f = reviewFacts(book);
  const fmt = reviewFormatOf(book);
  const paras = reviewParagraphs(r.text);
  return '<div class="field m-card rev-journal">' +
    '<div class="rev-jhead">Book review</div>' +
    '<div class="rev-jdiv">' + icon('heart') + '</div>' +
    '<div class="rev-jtop">' +
    (typeof coverHTML === 'function' ? coverHTML(book, 'rev-jcover') : '') +
    reviewFactsHTML(f) + '</div>' +
    '<div class="rev-jpanel rev-jrating"><div class="rev-jlabel">My rating</div>' +
    '<div class="rev-jstars">' + reviewStarsHTML(f.rating) + '</div>' +
    (f.spice > 0 ? '<div class="rev-jspice">' + '🌶️'.repeat(Math.min(5, Math.round(f.spice))) + ' spice</div>' : '') +
    '</div>' +
    '<div class="rev-jrow2">' + reviewFormatHTML(fmt) +
    (r.faveCharacter ? '<div class="rev-jpanel rev-jfave"><div class="rev-jlabel">Fave character</div>' +
      '<div class="rev-jfave-name">' + esc(r.faveCharacter) + '</div></div>' : '') +
    '</div>' +
    (r.spoiler ? '<div class="rev-spoilertag">' + icon('warn') + ' Spoilers</div>' : '') +
    reviewProseHTML(paras, '') +
    '<div class="rev-jactions">' +
    '<button class="btn sm" id="rev-edit">Edit review</button>' +
    '<button class="btn sm ghost" id="rev-export">' + icon('share') + ' Share card</button>' +
    '</div></div>';
}

/* The no-review entry: a finished book without a review gets a
 * gentle way in, never a form. */
export function reviewEntryHTML(book) {
  return '<div class="field m-card rev-entry"><label>' + icon('star') + ' Your review</label>' +
    '<p class="note" style="margin:2px 0 8px">Leave the journal page for this one — your review, in your own words.</p>' +
    '<button class="btn sm" id="rev-write">Write your review</button></div>';
}

/* ---------- the editor sheet ---------- */

/* The editor's body (coven sheet): the journal page itself, with
 * the editable parts in place — the card's fields, in the card's
 * order, in the card's presentation. The facts panel is the
 * card's own (read-only: the review flow never asks for facts);
 * the rating panel shows the book's stars exactly as the card
 * prints them (the rating itself is set in the Details tab — the
 * modal's draft/autosave owns that write, and the sheet does not
 * fork it); the format row is the card's tick row made tappable
 * (single-select, like the stored pick); the Fave Character panel
 * holds the name input (the app's themed .text-input control,
 * with this book's character names as suggestions when it has
 * them); and the ruled MY REVIEW panel holds the ONE textarea,
 * styled transparent over the panel so it reads as writing on
 * the page in either theme. Then the spoiler + share toggles.
 * Nothing here asks about tropes or triggers — by the User's
 * ruling, the review flow never does. */
export function reviewEditorHTML(book) {
  const r = reviewOf(book) || { text: '', spoiler: false, shared: false, faveCharacter: '' };
  const has = !!reviewOf(book);
  const f = reviewFacts(book);
  const fmt = reviewFormatOf(book);
  const names = (book && Array.isArray(book.characters) ? book.characters : [])
    .map(c => typeof c === 'string' ? c : (c && c.name) || '').filter(Boolean);
  const tick = (key, label) => {
    const meta = (typeof FORMAT_META !== 'undefined' && FORMAT_META[key]) || { ic: 'physical' };
    const on = fmt === key;
    return '<button type="button" class="rev-jfmt rev-fmt-cell' + (on ? ' on' : '') + '" data-rev-fmt="' + key + '" aria-pressed="' + on + '">' +
      icon(meta.ic) + '<span>' + label + '</span>' +
      '<span class="rev-jbox">' + (on ? '✕' : '') + '</span></button>';
  };
  return '<div class="rev-sheet rev-jedit">' +
    '<div class="rev-jtop">' +
    (typeof coverHTML === 'function' ? coverHTML(book, 'rev-jcover') : '') +
    reviewFactsHTML(f) + '</div>' +
    '<div class="rev-jpanel rev-jrating"><div class="rev-jlabel">My rating</div>' +
    '<div class="rev-jstars">' + reviewStarsHTML(f.rating) + '</div>' +
    (f.spice > 0 ? '<div class="rev-jspice">' + '🌶️'.repeat(Math.min(5, Math.round(f.spice))) + ' spice</div>' : '') +
    '</div>' +
    '<div class="rev-jrow2">' +
    '<div class="rev-jpanel rev-jfmt-panel"><div class="rev-jfmt-row">' +
    tick('audio', 'Audio') + tick('physical', 'Physical') + tick('ebook', 'Ebook') +
    '</div></div>' +
    '<div class="rev-jpanel rev-jfave"><div class="rev-jlabel"><label for="rev-fave">Fave character</label></div>' +
    '<input type="text" id="rev-fave" class="text-input" maxlength="' + REVIEW_FAVE_MAX + '" placeholder="The one who stole the book…" value="' + esc(r.faveCharacter) + '"' +
    (names.length ? ' list="rev-fave-list"' : '') + '>' +
    (names.length ? '<datalist id="rev-fave-list">' + names.map(n => '<option value="' + esc(n) + '">').join('') + '</datalist>' : '') +
    '</div>' +
    '</div>' +
    '<div class="rev-jpanel rev-jprose"><div class="rev-jlabel"><label for="rev-text">My review</label></div>' +
    '<div class="rev-jlines"><textarea id="rev-text" class="rev-textarea" rows="7" maxlength="' + REVIEW_TEXT_MAX + '" placeholder="Your review, in your own words…">' + esc(r.text) + '</textarea></div>' +
    '</div>' +
    '<label class="rev-check"><input type="checkbox" id="rev-spoiler"' + (r.spoiler ? ' checked' : '') + '> This review contains spoilers</label>' +
    '<div class="rev-share" id="rev-share-row">' +
    '<label class="rev-check"><input type="checkbox" id="rev-share"' + (r.shared ? ' checked' : '') + '> Share to Circle</label>' +
    '<p class="note" style="margin:4px 0 0">' +
    (r.shared ? 'Your Circle can see this review on this book.'
              : 'Only you can see your review. Sharing shows it to your Circle on this book — never anywhere else.') +
    '</p></div>' +
    '<div class="row-flex" style="margin-top:10px">' +
    '<button class="btn sm" id="rev-save">Save review</button>' +
    (has ? '<button class="taplink" id="rev-remove">Remove review</button>' : '') +
    '</div></div>';
}

/* Read the editor sheet's fields (the commit reads the live
 * inputs, like the modal's own form commit does). The format pick
 * is sheet state, not a form field — the caller passes it in. */
function reviewReadForm(fmt) {
  const g = id => { const el = document.getElementById(id); return el ? el.value : ''; };
  const c = id => { const el = document.getElementById(id); return !!(el && el.checked); };
  return { text: g('rev-text'),
    faveCharacter: g('rev-fave'), format: fmt, spoiler: c('rev-spoiler') };
}

/* Fill #m-review in the book modal: the journal card when a
 * review exists, the gentle entry when it doesn't. The section
 * exists for finished books and for any book already carrying a
 * review (a book un-finished later keeps its review reachable);
 * every other book leaves the slot empty. */
export function fillReviewSection(book) {
  const slot = document.getElementById('m-review');
  if (!slot || !book) return;
  if (book.status !== 'read' && !reviewOf(book)) { slot.innerHTML = ''; return; }
  if (reviewOf(book)) {
    slot.innerHTML = reviewJournalHTML(book);
    const editBtn = slot.querySelector('#rev-edit');
    if (editBtn) editBtn.addEventListener('click', () => openReviewEditor(book, editBtn));
    const exportBtn = slot.querySelector('#rev-export');
    if (exportBtn) exportBtn.addEventListener('click', () => shareReviewCard(book.id));
  } else {
    slot.innerHTML = reviewEntryHTML(book);
    const writeBtn = slot.querySelector('#rev-write');
    if (writeBtn) writeBtn.addEventListener('click', () => openReviewEditor(book, writeBtn));
  }
  // Projection housekeeping: a shared review's server copy heals
  // toward the local truth at modal open (offline edits, key-moving
  // title changes) — round 1's discipline, unchanged.
  if (typeof cloudUser !== 'undefined' && cloudUser) {
    reviewSupported().then(ok => {
      if (!document.body.contains(slot)) return;
      if (ok) reviewSyncProjection(book);
    });
  }
}

/* Open the review editor as a coven sheet (which wires the shared
 * swipe-to-dismiss itself — the standing app rule). Save commits
 * the whole form at once — text, fave name, format, spoiler, and
 * the share toggle — and the projection follows the saved truth
 * with the same refusal/failure handling the toggle always had:
 * a refused or unreachable share reverts the flag and says so;
 * the private review is never at stake. */
export function openReviewEditor(book, opener) {
  if (!book || typeof covenOpenSheet !== 'function') return;
  const prevShared = !!((reviewOf(book) || {}).shared);
  const ref = covenOpenSheet('Your review', reviewEditorHTML(book), opener || null);
  const sheet = ref.sheet;
  // Format pick: the card's tick row, single-select — ticking a
  // box ticks it and unticks the others; tapping the ticked one
  // again clears the pick back to unmarked.
  let fmt = reviewFormatOf(book);
  sheet.querySelectorAll('[data-rev-fmt]').forEach(btn => btn.addEventListener('click', () => {
    const key = btn.getAttribute('data-rev-fmt');
    fmt = (fmt === key) ? '' : key;
    sheet.querySelectorAll('[data-rev-fmt]').forEach(b => {
      const on = b.getAttribute('data-rev-fmt') === fmt;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      const box = b.querySelector('.rev-jbox');
      if (box) box.textContent = on ? '✕' : '';
    });
  }));
  // The share row needs the server: signed out or pre-migration
  // (either review migration) it hides, so the toggle never
  // promises a share that cannot land. An already-shared review
  // keeps its flag either way — hiding is not unsharing.
  const shareRow = sheet.querySelector('#rev-share-row');
  let shareSupported = null; // null while the probe is still out
  if (typeof cloudUser === 'undefined' || !cloudUser) {
    shareSupported = false;
    if (shareRow) shareRow.style.display = 'none';
  } else {
    reviewSupported().then(ok => {
      shareSupported = ok;
      if (!ok && shareRow && document.body.contains(sheet)) shareRow.style.display = 'none';
    });
  }
  const removeBtn = sheet.querySelector('#rev-remove');
  if (removeBtn) removeBtn.addEventListener('click', async () => {
    const okRm = await confirmModal('Remove your review of “' + (book.title || 'this book') + '”?', { okLabel: 'Remove' });
    if (!okRm) return;
    delete book.review;
    saveLibrary();
    if (prevShared) reviewRetract(book);
    toast('Review removed');
    ref.close();
    fillReviewSection(book);
    fillCircleReviews(book);
  });
  const saveBtn = sheet.querySelector('#rev-save');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    // Read the form ONCE, now: after an await the DOM may belong
    // to another sheet, and a late re-read would write that
    // sheet's text into this book's review.
    const form = reviewReadForm(fmt);
    const shareBox = sheet.querySelector('#rev-share');
    // If the support probe is still out, settle it before
    // deciding what the checkbox means — guessing here would
    // either promise a share that cannot land or silently
    // unshare a review the reader meant to keep shared.
    let usable = shareSupported;
    if (usable === null) usable = await reviewSupported();
    const wantShared = (usable && shareBox) ? shareBox.checked : prevShared;
    const saved = reviewSet(book, Object.assign({}, form, { shared: wantShared }));
    if (!saved) { toast('Write a line or two first — an empty review isn’t saved'); return; }
    saveLibrary();
    track('review_saved');
    ref.close();
    fillReviewSection(book);
    if (!usable) {
      // No server to project through: the local save stands, and
      // a shared flag heals at the next supported sync.
      toast('Review saved');
      if (saved.shared) reviewSyncProjection(book);
      return;
    }
    if (saved.shared) {
      const res = await reviewProject(book);
      if (res === 'ok') {
        track('review_shared');
        toast(prevShared ? 'Review saved' : 'Shared to your Circle');
      } else if (res === 'refused') {
        reviewSet(book, Object.assign({}, form, { shared: false }));
        saveLibrary();
        fillReviewSection(book);
        toast('Saved privately — the wording tripped the same screen that guards bios and handles, so it couldn’t be shared');
      } else {
        reviewSet(book, Object.assign({}, form, { shared: false }));
        saveLibrary();
        fillReviewSection(book);
        toast('Review saved privately — couldn’t reach the share just now');
      }
    } else {
      if (prevShared) { await reviewRetract(book); toast('Review saved — no longer shared'); }
      else toast('Review saved');
    }
  });
}

/* ---------- the Circle's reviews: cards in my modal ---------- */

/* One friend's shared review as a journal card — the same page
 * the owner sees, read-only, with the author's header where the
 * owner's buttons would be. Facts come from MY copy of the book
 * (same work; the reader payload carries no metadata), while the
 * rating, spice and fave name are the AUTHOR's, from the payload.
 * The format row is omitted here on purpose: the author's format
 * pick is not part of the projection, and ticking MY format on
 * THEIR card would attribute my reading to them.
 * Spoiler-flagged prose renders blurred until revealed (the
 * courtesy gate — see header). */
export function circleReviewCardHTML(rv, revealed, book) {
  const profile = { user_id: rv.author_id, first_name: rv.first_name || '', last_name: '', avatar_id: rv.avatar_id || '', handle: rv.handle || '' };
  const name = (typeof friendDisplayName === 'function') ? friendDisplayName(profile, 'A reader') : (rv.handle ? '@' + rv.handle : 'A reader');
  const avatar = (typeof circAvatarHTML === 'function') ? circAvatarHTML(profile, 'c-avatar') : '';
  const rating = Number(rv.my_rating) || 0;
  const spice = Number(rv.spice) || 0;
  const f = reviewFacts(book);
  const paras = reviewParagraphs(rv.review_text);
  const gated = rv.spoiler && !revealed;
  return '<div class="rev-ccard" data-rev-author="' + esc(rv.author_id || '') + '">' +
    '<div class="rev-chead">' + avatar + '<b>' + esc(name) + '</b>' +
    (rv.handle ? '<span class="rev-handle">@' + esc(rv.handle) + '</span>' : '') + '</div>' +
    '<div class="rev-jhead">Book review</div>' +
    '<div class="rev-jdiv">' + icon('heart') + '</div>' +
    '<div class="rev-jtop">' +
    (book && typeof coverHTML === 'function' ? coverHTML(book, 'rev-jcover') : '') +
    reviewFactsHTML(f) + '</div>' +
    '<div class="rev-jpanel rev-jrating"><div class="rev-jlabel">Their rating</div>' +
    '<div class="rev-jstars">' + reviewStarsHTML(rating) + '</div>' +
    (spice > 0 ? '<div class="rev-jspice">' + '🌶️'.repeat(Math.min(5, Math.round(spice))) + ' spice</div>' : '') +
    '</div>' +
    (rv.fave_character ? '<div class="rev-jpanel rev-jfave"><div class="rev-jlabel">Fave character</div>' +
      '<div class="rev-jfave-name">' + esc(rv.fave_character) + '</div></div>' : '') +
    (rv.spoiler ? '<div class="rev-spoilertag">' + icon('warn') + ' Spoilers</div>' : '') +
    reviewProseHTML(paras, gated ? ' rev-blur' : '', 'Their review') +
    (rv.spoiler ? '<button class="taplink rev-reveal" data-rev-reveal="' + esc(rv.author_id || '') + '">' +
      (gated ? 'Reveal anyway' : 'Hide again') + '</button>' : '') +
    '</div>';
}

export function circleReviewsHTML(reviews, revealedIds, book) {
  if (!reviews || !reviews.length) return '';
  const rev = revealedIds || {};
  return '<div class="field m-card rev-circle"><label>' + icon('friends') + ' From your Circle</label>' +
    reviews.map(rv => circleReviewCardHTML(rv, !!rev[rv.author_id], book)).join('') + '</div>';
}

/* Fill #m-circle-reviews in the book modal. Every early return
 * leaves the slot EMPTY (feature invisible): signed out,
 * pre-migration, shield-held, or any read failure — the
 * marginalia discipline. Staleness is the js/235 discipline: the
 * slot is stamped with the book's key and re-checked after every
 * await. */
export async function fillCircleReviews(book) {
  const slot = document.getElementById('m-circle-reviews');
  if (!slot || !book || typeof recoKey !== 'function') return;
  const key = recoKey(book);
  slot.setAttribute('data-rev-key', key || '');
  const fresh = () => document.body.contains(slot) && slot.getAttribute('data-rev-key') === key;
  if (!key || typeof cloudUser === 'undefined' || !cloudUser) return;
  if (!(await reviewSupported())) return;
  if (!fresh()) return;
  /* Shield before the fetch (the v525 discipline): the reader RPC
   * is never called for a book the viewer's shield holds — the
   * reviews are held whole behind a content-free line. */
  if (typeof shieldOn === 'function' && shieldOn() && typeof shieldIsHighSpice === 'function') {
    let smap = {};
    if (typeof shieldSpiceMapFor === 'function') {
      try { smap = await shieldSpiceMapFor([book]); } catch (e) { smap = {}; }
    }
    if (!fresh()) return;
    if (shieldIsHighSpice(book, smap)) {
      slot.innerHTML = '<div class="field m-card"><p class="note" style="margin:0">Circle reviews are hidden by your content shield for this book.</p></div>';
      return;
    }
  }
  const reviews = await circleReviewsFetch(book);
  if (!fresh()) return;
  if (!reviews || !reviews.length) { slot.innerHTML = ''; return; }
  paintCircleReviews(slot, reviews, {}, book);
}
/* Render the fetched cards and wire the reveal toggles. A toggle
 * re-renders from the SAME payload — only the courtesy blur
 * changes, so revealing never refetches. */
export function paintCircleReviews(slot, reviews, revealed, book) {
  slot.innerHTML = circleReviewsHTML(reviews, revealed, book);
  if (typeof circleUpgradeAvatars === 'function') { try { circleUpgradeAvatars(slot); } catch (e) {} }
  slot.querySelectorAll('[data-rev-reveal]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.getAttribute('data-rev-reveal');
    revealed[id] = !revealed[id];
    paintCircleReviews(slot, reviews, revealed, book);
  }));
}

/* ---------- the finish offer ---------- */

/* Books whose finish offer has been shown-and-dismissed on this
 * device. A nudge state, not a user detail — it stays local (the
 * ADR-006 transient class): a second device may offer once more,
 * and the review section is always in the modal either way. */
export function reviewOfferSeen(id) {
  try {
    const seen = JSON.parse(localStorage.getItem(REVIEW_OFFER_KEY) || '[]');
    return Array.isArray(seen) && seen.indexOf(id) >= 0;
  } catch (e) { return false; }
}
export function reviewOfferMark(id) {
  try {
    const seen = JSON.parse(localStorage.getItem(REVIEW_OFFER_KEY) || '[]');
    if (Array.isArray(seen) && seen.indexOf(id) < 0) {
      seen.push(id);
      localStorage.setItem(REVIEW_OFFER_KEY, JSON.stringify(seen.slice(-200)));
    }
  } catch (e) {}
}
/* Called from the modal's deferred celebrations when a book newly
 * lands on Read. Offers once, dismissibly, and never gates
 * anything — skipping costs one tap and the review section waits
 * in the modal regardless. */
export function maybeReviewOffer(book) {
  if (!book || book.status !== 'read') return;
  if (reviewOf(book)) return;
  if (reviewOfferSeen(book.id)) return;
  if (typeof covenOpenSheet !== 'function') return;
  reviewOfferMark(book.id); // shown is shown, whichever way it closes
  track('review_offer_shown');
  const body =
    '<p class="note" style="margin-top:0">Leave your review while it’s fresh — your take on the whole book, in your own words. It’s just for you unless you choose to share it with your Circle.</p>' +
    '<div class="modal-actions"><button class="btn" id="rev-offer-write">Write your review</button>' +
    '<button class="btn ghost" id="rev-offer-skip">Not now</button></div>';
  const ref = covenOpenSheet('You finished “' + (book.title || 'this book') + '”', body, null);
  ref.sheet.querySelector('#rev-offer-skip').addEventListener('click', () => ref.close());
  ref.sheet.querySelector('#rev-offer-write').addEventListener('click', () => {
    ref.close();
    // Open the book first (the modal is the context the editor
    // belongs to), then the editor sheet over it, focused on the
    // first field — the offer's whole job is one warm handoff.
    if (typeof openBookFromEl === 'function') openBookFromEl(null, book.id);
    setTimeout(() => {
      openReviewEditor(book);
      const ta = document.getElementById('rev-text');
      if (ta) { try { ta.focus({ preventScroll: true }); } catch (e) {} }
    }, 350);
  });
}

/* ---------- the export card ---------- */

/* The card's content model (pure): the book's own facts + the
 * review, exactly as the card prints them. Anonymous by decision —
 * no name, no handle, ever. */
export function reviewCardModel(book) {
  const r = reviewOf(book);
  if (!book || !r) return null;
  const f = reviewFacts(book);
  return {
    title: f.title, authors: f.authors, genre: f.genre, pages: f.pages,
    published: f.published, rating: f.rating, spice: f.spice,
    format: reviewFormatOf(book), faveCharacter: r.faveCharacter,
    text: r.text,
    spoiler: r.spoiler,
  };
}
/* The prose piece as the journal prints it: the one text split
 * into its paragraphs, NO labels — the template's review panel
 * is one flowing text, and the export matches the in-app page. */
export function reviewCardParagraphs(model) {
  if (!model) return [];
  return reviewParagraphs(model.text);
}
/* Word-boundary truncation for the card's last visible line. */
export function reviewEllipsize(text, max) {
  const t = String(text || '');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + '…';
}

/* Parse a CSS color (hex or rgb()/rgba()) into [r, g, b], or
 * null when it is in a shape canvas math cannot use. */
function reviewColorRGB(c) {
  const s = String(c || '').trim();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3) h = h.split('').map(ch => ch + ch).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return null;
}
/* c1 laid over c2 at t opacity — the canvas stand-in for the
 * color-mix tints the in-app panels use. */
function reviewColorMix(c1, c2, t) {
  const a = reviewColorRGB(c1), b = reviewColorRGB(c2);
  if (!a || !b) return c2;
  return 'rgb(' + a.map((v, i) => Math.round(v * t + b[i] * (1 - t))).join(', ') + ')';
}
function reviewColorAlpha(c, a) {
  const rgb = reviewColorRGB(c);
  if (!rgb) return c;
  return 'rgba(' + rgb.join(', ') + ', ' + a + ')';
}

/* The export card's palette, read from the ACTIVE theme at
 * export time (round 3, the User's direction): the same custom
 * properties the app is rendering with become the card's paper,
 * panels, ink and accents, so the keepsake wears the reader's
 * theme like the in-app page does. Panel tints mirror the in-app
 * journal's color-mix washes (accent over card for the facts,
 * gold for the rating, info for the format row, accent-deep for
 * the fave panel); the ruled lines are the theme's ink at low
 * alpha. Legibility is by construction — a theme's ink-on-bg and
 * ink-on-card pairings are the pairings the theme contrast gate
 * already holds. The fallbacks are the app's own default-theme
 * values, used only if a token cannot be read at all. */
export function reviewCardPalette() {
  const FALLBACK = {
    paper: '#faf5ec', panel: '#fffdf7', line: '#e2d4bd', ink: '#2c2333',
    mut: '#6f5f78', gold: '#a87b24', faint: '#75657e', accent: '#e5488f',
    danger: '#c64f4f', deep: '#c2377a', info: '#6aa8e5',
  };
  const NAMES = { paper: '--bg', panel: '--card', line: '--line', ink: '--ink',
    mut: '--muted', gold: '--gold', faint: '--faint', accent: '--accent',
    danger: '--danger', deep: '--accent-deep', info: '--info' };
  const P = Object.assign({}, FALLBACK);
  try {
    const cs = getComputedStyle(document.documentElement);
    for (const k of Object.keys(NAMES)) {
      const v = (cs.getPropertyValue(NAMES[k]) || '').trim();
      if (v) P[k] = v;
    }
  } catch (e) {}
  return {
    paper: P.paper, panel: P.panel, line: P.line, ink: P.ink, mut: P.mut,
    gold: P.gold, starOff: P.faint, rose: P.accent, red: P.danger, purple: P.deep,
    tints: {
      facts: reviewColorMix(P.accent, P.panel, 0.09),
      rating: reviewColorMix(P.gold, P.panel, 0.10),
      format: reviewColorMix(P.info, P.panel, 0.09),
      fave: reviewColorMix(P.deep, P.panel, 0.12),
    },
    rule: reviewColorAlpha(P.ink, 0.16),
    spoilerBg: reviewColorAlpha(P.accent, 0.16),
  };
}

/* The export card drawn as the journal template itself: the
 * ACTIVE theme's palette (reviewCardPalette — paper, panels,
 * ink, accents all read live), big stars, the facts beside the
 * cover, format ticks, the fave name, and the review on ruled
 * lines. The layout is the template's; only the colours follow
 * the reader's theme. Branding stays the shared cardFooter
 * (ADR-010), and the card stays anonymous. */
export async function drawReviewCard(book) {
  const model = reviewCardModel(book);
  if (!model) return null;
  const W = 1080, H = 1920;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const x = cv.getContext('2d');
  if (!x) return null;
  const pal = reviewCardPalette();
  const PAPER = pal.paper, PANEL = pal.panel, LINE = pal.line, INK = pal.ink,
    MUT = pal.mut, GOLD = pal.gold, STAR_OFF = pal.starOff, ROSE = pal.rose,
    RED = pal.red, PURPLE = pal.purple;
  const TINTS = pal.tints;
  const MX = 64, CW = W - MX * 2, BOTTOM = 1770;
  const img = (typeof loadCoverImage === 'function') ? await loadCoverImage(book.cover) : null;
  const panel = (px, py, pw, ph, fill) => {
    x.fillStyle = fill;
    cvRoundRect(x, px, py, pw, ph, 26); x.fill();
    x.strokeStyle = LINE; x.lineWidth = 3;
    cvRoundRect(x, px, py, pw, ph, 26); x.stroke();
  };
  const paint = (withCover) => {
    x.fillStyle = PAPER; x.fillRect(0, 0, W, H);
    x.textAlign = 'center';
    /* Header: the template's own words, one heart divider — the
     * card's only ornaments. */
    try { x.letterSpacing = '12px'; } catch (e) {}
    x.fillStyle = INK; x.font = '900 78px system-ui, sans-serif';
    x.fillText('BOOK REVIEW', W / 2, 128);
    try { x.letterSpacing = '0px'; } catch (e) {}
    x.fillStyle = ROSE; x.font = '44px Georgia, serif';
    x.fillText('♥', W / 2, 188);
    let y = 226;
    if (model.spoiler) {
      const label = '⚠ SPOILERS';
      x.font = '600 32px system-ui, sans-serif';
      const tw = x.measureText(label).width + 56;
      x.fillStyle = pal.spoilerBg;
      cvRoundRect(x, (W - tw) / 2, y - 34, tw, 52, 26); x.fill();
      x.fillStyle = ROSE;
      x.fillText(label, W / 2, y + 4);
      y += 48;
    }
    /* Cover + facts. The facts panel matches the cover's height;
     * a value too wide for its row is ellipsized, never wrapped
     * into the next row. */
    const topY = y + 8, covW = 296, covH = 444;
    if (withCover && img) {
      x.save();
      cvRoundRect(x, MX, topY, covW, covH, 16); x.clip();
      const s = Math.max(covW / img.width, covH / img.height);
      const dw = img.width * s, dh = img.height * s;
      x.drawImage(img, MX - (dw - covW) / 2, topY - (dh - covH) / 2, dw, dh);
      x.restore();
      x.strokeStyle = LINE; x.lineWidth = 3;
      cvRoundRect(x, MX, topY, covW, covH, 16); x.stroke();
    } else {
      panel(MX, topY, covW, covH, PANEL);
      x.fillStyle = ROSE; x.font = '150px Georgia, serif';
      x.fillText('❝', MX + covW / 2, topY + 250);
      x.fillStyle = MUT; x.font = 'italic 30px Georgia, serif';
      cvWrap(x, model.title, covW - 48).slice(0, 3).forEach((t, i) => x.fillText(t, MX + covW / 2, topY + 310 + i * 40));
    }
    const fx = MX + covW + 24, fw = W - MX - fx;
    panel(fx, topY, fw, covH, TINTS.facts);
    const facts = [['Title', model.title], ['Author', model.authors], ['Genre', model.genre],
      ['Pages', model.pages ? String(model.pages) : ''], ['Published', model.published]].filter(r => r[1]);
    x.textAlign = 'left';
    let fy = topY + 66;
    for (const [label, value] of facts) {
      x.fillStyle = INK; x.font = '700 31px system-ui, sans-serif';
      const lw = x.measureText(label + ':').width;
      x.fillText(label + ':', fx + 28, fy);
      x.font = 'italic 38px Georgia, serif';
      const avail = fw - 56 - lw - 14;
      let v = value;
      while (v.length > 4 && x.measureText(v).width > avail) v = reviewEllipsize(v, v.length - 4);
      x.fillText(v, fx + 42 + lw, fy);
      fy += 76;
    }
    y = topY + covH + 24;
    /* Rating panel: big stars, spice at the right. */
    panel(MX, y, CW, 158, TINTS.rating);
    x.fillStyle = INK; x.font = '700 30px system-ui, sans-serif';
    x.fillText('MY RATING', MX + 28, y + 52);
    const n = Math.max(0, Math.min(5, Math.round(model.rating)));
    x.font = '88px system-ui, sans-serif';
    x.fillStyle = GOLD;
    x.fillText('★'.repeat(n), MX + 28, y + 138);
    const starW = x.measureText('★'.repeat(n)).width;
    x.fillStyle = STAR_OFF;
    x.fillText('☆'.repeat(5 - n), MX + 28 + starW, y + 138);
    if (model.spice > 0) {
      x.font = '52px system-ui, sans-serif';
      x.textAlign = 'right';
      x.fillText('🌶️'.repeat(Math.min(5, Math.round(model.spice))), W - MX - 28, y + 132);
      x.textAlign = 'left';
    }
    y += 158 + 24;
    /* Format ticks + fave character share a row; without a fave
     * name the format panel takes the whole width. */
    const rowH = 176;
    const fmtW = model.faveCharacter ? 556 : CW;
    panel(MX, y, fmtW, rowH, TINTS.format);
    const cells = [['audio', '🎧', 'AUDIO'], ['physical', '📖', 'PHYSICAL'], ['ebook', '📱', 'EBOOK']];
    const cellW = fmtW / 3;
    cells.forEach(([key, glyph, label], i) => {
      const cx = MX + cellW * i + cellW / 2;
      x.textAlign = 'center';
      x.font = '46px system-ui, sans-serif';
      x.fillText(glyph, cx, y + 62);
      x.fillStyle = INK; x.font = '700 25px system-ui, sans-serif';
      x.fillText(label, cx, y + 102);
      x.strokeStyle = MUT; x.lineWidth = 3;
      x.strokeRect(cx - 21, y + 118, 42, 42);
      if (model.format === key) {
        x.fillStyle = RED; x.font = '900 54px system-ui, sans-serif';
        x.fillText('✕', cx, y + 158);
      }
    });
    x.textAlign = 'left';
    if (model.faveCharacter) {
      const px = MX + fmtW + 24, pw = W - MX - px;
      panel(px, y, pw, rowH, TINTS.fave);
      x.fillStyle = INK; x.font = '700 28px system-ui, sans-serif';
      x.fillText('FAVE CHARACTER', px + 28, y + 54);
      x.fillStyle = PURPLE; x.font = 'italic 52px Georgia, serif';
      let fv = model.faveCharacter;
      while (fv.length > 4 && x.measureText(fv).width > pw - 56) fv = reviewEllipsize(fv, fv.length - 4);
      x.fillText(fv, px + 28, y + 128);
    }
    y += rowH + 24;
    /* The review itself, on ruled lines. Baselines sit ON the
     * rules, like handwriting; paragraphs breathe one blank
     * line; whatever cannot fit ends ellipsized — the panel
     * never grows into the footer. */
    panel(MX, y, CW, BOTTOM - y, PANEL);
    x.fillStyle = INK; x.font = '700 30px system-ui, sans-serif';
    x.fillText('MY REVIEW', MX + 28, y + 54);
    const LINE_H = 58;
    const firstRule = y + 108;
    x.strokeStyle = pal.rule; x.lineWidth = 2;
    for (let ry = firstRule; ry < BOTTOM - 24; ry += LINE_H) {
      x.beginPath(); x.moveTo(MX + 28, ry); x.lineTo(W - MX - 28, ry); x.stroke();
    }
    x.fillStyle = INK; x.font = '42px Georgia, serif';
    let ly = firstRule;
    const paras = reviewCardParagraphs(model);
    for (let pi = 0; pi < paras.length; pi++) {
      if (pi > 0) ly += LINE_H; // the blank line between paragraphs
      const lines = cvWrap(x, paras[pi], CW - 56);
      for (let li = 0; li < lines.length; li++) {
        if (ly > BOTTOM - 24) break;
        let t = lines[li];
        const isLastFittable = ly + LINE_H > BOTTOM - 24;
        if ((li < lines.length - 1 || pi < paras.length - 1) && isLastFittable) t = reviewEllipsize(t, 44);
        x.fillText(t, MX + 28, ly);
        ly += LINE_H;
        if (isLastFittable) break;
      }
      if (ly > BOTTOM - 24) break;
    }
    cardFooter(x, W, { color: MUT });
  };
  paint(!!img);
  if (img) {
    // Remote covers taint the canvas unless they're CORS-clean —
    // detect and fall back to the coverless card (js/170's rule).
    let tainted = false;
    try { cv.toDataURL(); } catch (e) { tainted = e && e.name === 'SecurityError'; }
    if (tainted) paint(false);
  }
  return cv;
}

export async function shareReviewCard(id) {
  const b = (typeof library !== 'undefined' && Array.isArray(library)) ? library.find(v => v.id === id) : null;
  if (!b || !reviewOf(b)) return;
  toast('Making your card… ✨');
  const cv = await drawReviewCard(b);
  if (!cv) { toast('Image export isn’t supported on this device'); return; }
  track('review_card_exported');
  const safe = String(b.title || 'book').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'book';
  shareCanvasFile(cv, 'cozy-libram-review-' + safe + '.png', (b.title || 'Book') + ' — my review');
}

/* ---- Compatibility bridge (ES-module transition pattern — see
   docs/es-modules-migration-plan.md §3) ---- */
window.REVIEW_FIELD_MAX = REVIEW_FIELD_MAX;
window.REVIEW_TEXT_MAX = REVIEW_TEXT_MAX;
window.REVIEW_FAVE_MAX = REVIEW_FAVE_MAX;
window.REVIEW_FORMATS = REVIEW_FORMATS;
window.REVIEW_OFFER_KEY = REVIEW_OFFER_KEY;
window.reviewOf = reviewOf;
window.reviewTextOf = reviewTextOf;
window.reviewParagraphs = reviewParagraphs;
window.reviewExists = reviewExists;
window.reviewSet = reviewSet;
window.reviewSupported = reviewSupported;
window.reviewProject = reviewProject;
window.reviewRetract = reviewRetract;
window.reviewSyncProjection = reviewSyncProjection;
window.circleReviewsFetch = circleReviewsFetch;
window.reviewFormatOf = reviewFormatOf;
window.reviewPublishedLabel = reviewPublishedLabel;
window.reviewFacts = reviewFacts;
window.reviewStarsHTML = reviewStarsHTML;
window.reviewJournalHTML = reviewJournalHTML;
window.reviewEntryHTML = reviewEntryHTML;
window.reviewEditorHTML = reviewEditorHTML;
window.openReviewEditor = openReviewEditor;
window.fillReviewSection = fillReviewSection;
window.circleReviewCardHTML = circleReviewCardHTML;
window.circleReviewsHTML = circleReviewsHTML;
window.fillCircleReviews = fillCircleReviews;
window.paintCircleReviews = paintCircleReviews;
window.reviewOfferSeen = reviewOfferSeen;
window.reviewOfferMark = reviewOfferMark;
window.maybeReviewOffer = maybeReviewOffer;
window.reviewCardModel = reviewCardModel;
window.reviewCardParagraphs = reviewCardParagraphs;
window.reviewCardPalette = reviewCardPalette;
window.reviewEllipsize = reviewEllipsize;
window.drawReviewCard = drawReviewCard;
window.shareReviewCard = shareReviewCard;
