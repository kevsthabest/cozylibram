'use strict';

/* ---------------- Book reviews (spec: docs/book-review-spec.md) ----
 * A finished book's structured verdict: what I loved, what didn't
 * land, who it's for — plus an author-set spoiler flag. The shape:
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
 * panel, format ticks, a Fave Character panel, and the three
 * fields as ONE prose piece on ruled lines — not a form. Editing
 * lives in a sheet (openReviewEditor); the card itself only
 * displays. The facts (genre, pages, published) are pulled from
 * the book's own metadata and the format ticks from its format
 * field: the review flow asks NOTHING beyond the review itself —
 * no tropes, no triggers, ever (the User's hard constraint).
 * faveCharacter joins the review with this restyle; its share
 * path is migration v655 (the six-arg review_project — the
 * five-arg door was dropped, never overloaded).
 */

/* ES MODULE (ES-modules migration, bridge-everything pass): this file is
   a real ES module — loaded via <script type="module"> in index.html.
   Its public surface is exported in place and republished on window by
   the compatibility bridge at the bottom of this file, so classic
   scripts keep resolving the same globals. See
   docs/es-modules-migration-plan.md (§3–§4) for the pattern. */

export const REVIEW_FIELD_MAX = 2000;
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

/* The normalized review on a book, or null. Storage shape on the
 * book record: { loved, didntLand, whoFor, spoiler, shared,
 * faveCharacter, format, updatedAt } — every field optional in
 * the wild, so reads normalize rather than trust. */
export function reviewOf(book) {
  const r = book && book.review;
  if (!r || typeof r !== 'object') return null;
  const out = {
    loved: String(r.loved || '').trim(),
    didntLand: String(r.didntLand || '').trim(),
    whoFor: String(r.whoFor || '').trim(),
    spoiler: !!r.spoiler,
    shared: !!r.shared,
    faveCharacter: String(r.faveCharacter || '').trim(),
    format: REVIEW_FORMATS.includes(r.format) ? r.format : '',
    updatedAt: r.updatedAt || null,
  };
  return reviewExists(out) ? out : null;
}
/* A review exists when any of the three text fields is non-empty —
 * an empty review is no review (the spec's existence rule). */
export function reviewExists(r) {
  return !!(r && (r.loved || r.didntLand || r.whoFor));
}
/* Write a review onto the book (or remove it, when the fields are
 * all empty). The shared flag is preserved across edits unless the
 * caller passes it — a shared review stays shared when its text is
 * edited, and the projection sync below pushes the new text. */
export function reviewSet(book, fields) {
  if (!book || !fields) return null;
  const prev = book.review && typeof book.review === 'object' ? book.review : {};
  const next = {
    loved: String(fields.loved || '').trim(),
    didntLand: String(fields.didntLand || '').trim(),
    whoFor: String(fields.whoFor || '').trim(),
    spoiler: !!fields.spoiler,
    shared: ('shared' in fields) ? !!fields.shared : !!prev.shared,
    /* The fave name and the format pick ride along like the
     * shared flag: preserved across edits unless the caller
     * passes them. Existence still turns on the three text
     * fields alone (reviewExists) — a name or a format with no
     * review text is not a review. */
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
      p_book_id: book.id, p_loved: r.loved, p_didnt_land: r.didntLand,
      p_who_for: r.whoFor, p_spoiler: r.spoiler, p_fave: r.faveCharacter,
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

/* ---------- private inline journal illustrations (ARIA-hidden) ---------- */
/* Module-private helpers only — never exported or bridged, so the module map
 * census stays byte-identical. Zero pictographic emoji: everything is inline
 * SVG inheriting theme CSS vars (icon-sweep compliant). */

function revHeaderLeftSVG() {
  return '<svg class="rev-jbook-art rev-jbook-left" viewBox="0 0 46 36" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M11 4.2c1.2-1.4 3.4-1.2 4 .5.6-1.7 2.8-1.9 4-.5 1.3 1.5-.1 4.1-4 6.5-3.9-2.4-5.3-5-4-6.5z" fill="var(--accent)" fill-opacity=".45" stroke="currentColor" stroke-width="1.4"/>' +
    '<path d="M24.5 5.5l1.3-2.5M27.8 8.2l2.6-1.2M28.6 12l2.6.2" stroke-width="1.4"/>' +
    '<path d="M6 21l23-3 10 5.5-23 3.5z" fill="var(--card2)"/>' +
    '<path d="M6 21l0 7.5 10 5.5 0-7.5z" fill="color-mix(in srgb, var(--ok, var(--gold)) 36%, var(--card))"/>' +
    '<path d="M16 27l23-3.5 0 7-23 3.5z" fill="var(--card)"/>' +
    '<path d="M19 29.5l17-2.6" stroke-width="1.1" opacity=".55"/>' +
    '</svg>';
}

function revHeaderRightSVG() {
  return '<svg class="rev-jbook-art rev-jbook-right" viewBox="0 -3 48 44" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M5 29l24-3 13 5.5-24 3.5z" fill="var(--card2)"/>' +
    '<path d="M5 29v5.5l13 5.5v-5.5z" fill="color-mix(in srgb, var(--gold) 45%, var(--card))"/>' +
    '<path d="M18 35l24-3.5v5L18 40z" fill="var(--card)"/>' +
    '<path d="M8 21.5l22-3 11 5-22 3z" fill="var(--card2)"/>' +
    '<path d="M8 21.5v5.5l11 5v-5.5z" fill="color-mix(in srgb, var(--info) 42%, var(--card))"/>' +
    '<path d="M19 26.5l22-3v5.5l-22 3z" fill="var(--card)"/>' +
    '<path d="M11 13.5l20-3 10 4.5-20 3.2z" fill="var(--card2)"/>' +
    '<path d="M11 13.5v5.5l10 4.7v-5.5z" fill="color-mix(in srgb, var(--accent) 42%, var(--card))"/>' +
    '<path d="M21 18.2l20-3.2v5l-20 3.7z" fill="var(--card)"/>' +
    '<path d="M23 5.5c.9-1.1 2.4-.9 2.9.4.5-1.3 2-1.5 2.9-.4 1 1.1-.1 3-2.9 4.7-2.8-1.7-3.9-3.6-2.9-4.7z" fill="var(--accent)" fill-opacity=".45" stroke-width="1.3"/>' +
    '</svg>';
}

function revSwoopHeartSVG() {
  return '<svg viewBox="0 0 180 22" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6 12c22 3.5 48 1 66-2.5" opacity=".45"/>' +
    '<path d="M174 12c-22 3.5-48 1-66-2.5" opacity=".45"/>' +
    '<path d="M90 17.5C84.2 13.6 82 9.5 84.3 6.6c1.6-2 4.3-1.4 5.7 1 1.4-2.4 4.1-3 5.7-1 2.3 2.9.1 7-5.7 10.9z" fill="var(--accent)" fill-opacity=".45" stroke="currentColor" stroke-width="1.6"/>' +
    '</svg>';
}

function revSparklePairSVG() {
  return '<svg class="rev-jsparkle" viewBox="0 0 18 28" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M11 2l1.1 4.2L16.3 7.3 12.1 8.4 11 12.6 9.9 8.4 5.7 7.3 9.9 6.2z" fill="var(--card)" fill-opacity=".8"/>' +
    '<path d="M5.5 16l.85 3.15L9.5 20l-3.15.85L5.5 24l-.85-3.15L1.5 20l3.15-.85z" fill="var(--card)" fill-opacity=".8"/>' +
    '</svg>';
}

function revCornerHeartsSVG() {
  return '<svg viewBox="0 0 36 30" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M23 11.5c-2.5-1.8-3.6-3.7-2.6-5.2.8-1.1 2.2-.8 2.9.4.8-1.2 2.2-1.4 2.9-.3.9 1.5-.3 3.4-3.2 5.1z" fill="var(--accent)" fill-opacity=".6" stroke="none"/>' +
    '<path d="M13 24c-3.4-2.3-4.9-4.7-3.6-6.7 1-1.5 2.9-1.1 3.9.6 1-1.6 2.9-1.9 3.9-.4 1.2 2-.4 4.4-4.2 6.5z" fill="var(--accent)" fill-opacity=".42" stroke="none"/>' +
    '<path d="M28 24.5c-1.8-1.2-2.6-2.5-1.9-3.5.5-.8 1.6-.6 2.1.3.5-.8 1.6-1 2.1-.2.7 1-.2 2.3-2.3 3.4z" fill="var(--accent)" fill-opacity=".5" stroke="none"/>' +
    '</svg>';
}

function revSmallHeartSVG() {
  return '<svg class="rev-jfave-heart" viewBox="0 0 18 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M9 14C3.6 10.6 1.8 7 3.7 4.3c1.3-1.8 3.8-1.4 5.3.8 1.5-2.2 4-2.6 5.3-.8 1.9 2.7.1 6.3-5.3 9.7z" fill="var(--accent)" fill-opacity=".48"/>' +
    '</svg>';
}

function revSprigSVG() {
  return '<svg viewBox="0 0 56 26" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M10 3l.8 2.8L13.6 6.6l-2.8.8L10 10.2l-.8-2.8-2.8-.8 2.8-.8z"/>' +
    '<path d="M5 13l.55 1.9L7.4 15.5l-1.85.55L5 17.9l-.55-1.85L2.6 15.5l1.85-.6z"/>' +
    '<path d="M24 23C30 16 39 10 51 5"/>' +
    '<path d="M31 17c-2.6-3.2-2.2-6 .4-7.6 1.5 2.6 1.4 5.6-.4 7.6z" fill="var(--ok, var(--gold))" fill-opacity=".22"/>' +
    '<path d="M37 12.5c-1.8-3.4-1.1-6.1 1.6-7.2 1.1 2.7.5 5.4-1.6 7.2z" fill="var(--ok, var(--gold))" fill-opacity=".22"/>' +
    '<path d="M34 16.5c3.5-.6 6.1.3 7.3 2.8-2.7 1.3-5.4.8-7.3-2.8z" fill="var(--ok, var(--gold))" fill-opacity=".22"/>' +
    '<path d="M41.5 11.2c3.2-.5 5.5.4 6.6 2.6-2.5 1.1-4.9.6-6.6-2.6z" fill="var(--ok, var(--gold))" fill-opacity=".22"/>' +
    '</svg>';
}

function revFormatIconSVG(key) {
  if (key === 'audio') {
    return '<svg class="rev-jfmt-ic" viewBox="0 0 38 30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M10.5 18v-4.5a8.5 8.5 0 0 1 17 0V18"/>' +
      '<rect x="7.5" y="16" width="5.2" height="9.2" rx="2.4" fill="color-mix(in srgb, var(--ink) 18%, var(--card))"/>' +
      '<rect x="25.3" y="16" width="5.2" height="9.2" rx="2.4" fill="color-mix(in srgb, var(--ink) 18%, var(--card))"/>' +
      '<path d="M2 15.5l2.5 1M3 19.5h2M36 15.5l-2.5 1M35 19.5h-2" stroke-width="1.4" opacity=".7"/>' +
      '</svg>';
  }
  if (key === 'physical') {
    return '<svg class="rev-jfmt-ic" viewBox="0 0 38 30" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M10 6.5l13-3.5 6.5 21.5-13 3.5z" fill="color-mix(in srgb, var(--accent) 34%, var(--card))"/>' +
      '<path d="M10 6.5l6.5 21.5-2.8.8c-1.8.4-2.8-.6-3.2-2L7.3 9c-.4-1.3.4-2.1 2.7-2.5z" fill="color-mix(in srgb, var(--accent) 55%, var(--card))"/>' +
      '<path d="M15.8 25.3l12.2-3.3" stroke-width="1.3" opacity=".6"/>' +
      '<path d="M14 27.6c4.2-1.2 8.4-2.4 13.8-3.5" stroke-width="1.4" opacity=".75"/>' +
      '</svg>';
  }
  return '<svg class="rev-jfmt-ic" viewBox="0 0 38 30" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="10.5" y="2.5" width="17" height="25" rx="3" fill="var(--card2)"/>' +
    '<rect x="13" y="5.5" width="12" height="17" rx="1.2" fill="var(--card)"/>' +
    '<path d="M15.5 9.5h7M15.5 13h7M15.5 16.5h5" stroke-width="1.25" opacity=".45"/>' +
    '<circle cx="19" cy="24.9" r=".9" fill="currentColor" stroke="none"/>' +
    '<path d="M5 10l2.2 1.2M4.5 14.5h2.4M33 10l-2.2 1.2M33.5 14.5h-2.4" stroke-width="1.4" opacity=".7"/>' +
    '</svg>';
}

/* Big template-style stars: accessible text fallback for screen readers &
 * DOM pins, plus five crisp outlined SVG stars (filled in warm gold with a
 * subtle glow; empty hollow with crisp ink outline). */
export function reviewStarsHTML(rating) {
  const n = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  const path = 'M14 2.4l3.48 7.05 7.78 1.13-5.63 5.49 1.33 7.75L14 20.16l-6.96 3.66 1.33-7.75-5.63-5.49 7.78-1.13z';
  let svgs = '';
  for (let i = 0; i < 5; i++) {
    svgs += '<svg class="rev-jstar ' + (i < n ? 'on' : 'off') + '" viewBox="0 0 28 28" aria-hidden="true">' +
      '<path d="' + path + '"/></svg>';
  }
  return '<span class="rev-sr">' + '★'.repeat(n) + '☆'.repeat(5 - n) + '</span>' + svgs;
}

/* The facts panel rows (Title / Author / Genre / Pages /
 * Published) — a row exists only when the book has the value.
 * Values sit on subtle fill-in notebook underlines with two tiny
 * corner hearts tucked into the bottom right. */
function reviewFactsHTML(f) {
  const row = (label, value) => value
    ? '<div class="rev-jfact"><b>' + label + ':</b> <span>' + esc(value) + '</span></div>' : '';
  return '<div class="rev-jpanel rev-jfacts">' +
    row('Title', f.title) + row('Author', f.authors) + row('Genre', f.genre) +
    row('Pages', f.pages ? String(f.pages) : '') + row('Published', f.published) +
    '<div class="rev-jfacts-hearts" aria-hidden="true">' + revCornerHeartsSVG() + '</div></div>';
}

/* The format tick row: three illustrated boxes, the read format
 * marked with the template's bold red cross. */
function reviewFormatHTML(fmt) {
  const box = (key, label) => {
    const on = fmt === key;
    return '<div class="rev-jfmt' + (on ? ' on' : '') + '">' + revFormatIconSVG(key) +
      '<span>' + label + '</span>' +
      '<span class="rev-jbox">' + (on ? '✕' : '') + '</span></div>';
  };
  return '<div class="rev-jpanel rev-jfmt-panel"><div class="rev-jfmt-row">' +
    box('audio', 'Audio') + box('physical', 'Physical') + box('ebook', 'Ebook') + '</div></div>';
}

/* The ruled prose panel: the review's text as ONE flowing piece —
 * loved, then what didn't land, then who it's for as the closing
 * paragraph. No sub-labels: the journal page doesn't have any. */
function reviewProseHTML(paragraphs, extraCls, label) {
  return '<div class="rev-jpanel rev-jprose">' +
    '<div class="rev-jprose-head"><div class="rev-jlabel">' + (label || 'My review') + ':</div>' +
    '<span class="rev-jsprig" aria-hidden="true">' + revSprigSVG() + '</span></div>' +
    '<div class="rev-jlines' + (extraCls || '') + '">' +
    paragraphs.map(t => '<p>' + esc(t) + '</p>').join('') + '</div></div>';
}

/* Shared fave-character panel with inner highlight pill and flanking hearts. */
function reviewFaveHTML(name) {
  return '<div class="rev-jpanel rev-jfave"><div class="rev-jlabel">Fave character:</div>' +
    '<div class="rev-jfave-pill">' + revSmallHeartSVG() +
    '<span class="rev-jfave-name">' + esc(name) + '</span>' +
    revSmallHeartSVG() + '</div></div>';
}

/* Shared header banner: illustrated book stacks + pill title + swoop heart. */
function reviewHeaderHTML() {
  return '<div class="rev-jbanner">' + revHeaderLeftSVG() +
    '<div class="rev-jhead">Book review</div>' + revHeaderRightSVG() + '</div>' +
    '<div class="rev-jdiv">' + revSwoopHeartSVG() + '</div>';
}

/* Shared rating panel: sparkles flanking 5 crisp SVG stars + optional spice. */
function reviewRatingPanelHTML(rating, spice, label) {
  return '<div class="rev-jpanel rev-jrating"><div class="rev-jlabel">' + label + ':</div>' +
    '<div class="rev-jstars-wrap">' + revSparklePairSVG() +
    '<div class="rev-jstars">' + reviewStarsHTML(rating) + '</div>' +
    revSparklePairSVG() + '</div>' +
    (spice > 0 ? '<div class="rev-jspice">' + '🌶️'.repeat(Math.min(5, Math.round(spice))) + ' spice</div>' : '') +
    '</div>';
}

/* The owner's journal card: the review's resting state in the
 * modal. Display only — editing lives in the editor sheet. */
export function reviewJournalHTML(book) {
  const r = reviewOf(book);
  if (!r) return '';
  const f = reviewFacts(book);
  const fmt = reviewFormatOf(book);
  const paras = [r.loved, r.didntLand, r.whoFor].filter(Boolean);
  return '<div class="field m-card rev-journal">' +
    reviewHeaderHTML() +
    '<div class="rev-jgrid-top">' +
    (typeof coverHTML === 'function' ? coverHTML(book, 'rev-jcover') : '') +
    '<div class="rev-jright">' + reviewFactsHTML(f) +
    reviewRatingPanelHTML(f.rating, f.spice, 'My rating') + '</div></div>' +
    '<div class="rev-jrow2' + (r.faveCharacter ? '' : ' rev-jrow2-solo') + '">' +
    reviewFormatHTML(fmt) +
    (r.faveCharacter ? reviewFaveHTML(r.faveCharacter) : '') +
    '</div>' +
    (r.spoiler ? '<div class="rev-spoilertag">' + icon('warn') + ' Spoilers</div>' : '') +
    reviewProseHTML(paras, '') +
    '<div class="rev-jactions">' +
    '<button class="btn sm" id="rev-edit">Edit review</button>' +
    '<button class="btn sm ghost" id="rev-export">' + icon('share') + ' Share card</button>' +
    '</div></div>';
}

/* The no-review entry: a finished book without a review gets a
 * warm mini-journal teaser, never a form. */
export function reviewEntryHTML(book) {
  return '<div class="field m-card rev-entry">' +
    '<div class="rev-entry-eyebrow">Book review</div>' +
    '<div class="rev-jdiv rev-entry-div">' + revSwoopHeartSVG() + '</div>' +
    '<p class="note rev-entry-copy">Leave the journal page for this one — what you loved, what didn’t land, who it’s for.</p>' +
    '<button class="btn sm" id="rev-write">Write your review</button></div>';
}

/* ---------- the editor sheet ---------- */

/* The editor's body (coven sheet): the three text fields as they
 * have always been, plus the fave-character name (free text, with
 * this book's character names as suggestions when it has them),
 * the format pick, and the spoiler + share toggles. Nothing here
 * asks about tropes or triggers — by the User's ruling, the
 * review flow never does. */
export function reviewEditorHTML(book) {
  const r = reviewOf(book) || { loved: '', didntLand: '', whoFor: '', spoiler: false, shared: false, faveCharacter: '' };
  const has = !!reviewOf(book);
  const fmt = reviewFormatOf(book);
  const names = (book && Array.isArray(book.characters) ? book.characters : [])
    .map(c => typeof c === 'string' ? c : (c && c.name) || '').filter(Boolean);
  const fmtBtn = (key, label) =>
    '<button type="button" class="rev-fmt-btn' + (fmt === key ? ' active' : '') + '" data-rev-fmt="' + key + '" aria-pressed="' + (fmt === key) + '">' + label + '</button>';
  return '<div class="rev-sheet">' +
    '<div class="field"><label for="rev-loved">What I loved</label>' +
    '<textarea id="rev-loved" rows="3" maxlength="' + REVIEW_FIELD_MAX + '" placeholder="The parts that stayed with you…">' + esc(r.loved) + '</textarea></div>' +
    '<div class="field"><label for="rev-didnt">What didn’t land</label>' +
    '<textarea id="rev-didnt" rows="3" maxlength="' + REVIEW_FIELD_MAX + '" placeholder="The one honest critique…">' + esc(r.didntLand) + '</textarea></div>' +
    '<div class="field"><label for="rev-who">Who it’s for</label>' +
    '<textarea id="rev-who" rows="2" maxlength="' + REVIEW_FIELD_MAX + '" placeholder="Readers who love…">' + esc(r.whoFor) + '</textarea></div>' +
    '<div class="field"><label for="rev-fave">Fave character</label>' +
    '<input type="text" id="rev-fave" maxlength="' + REVIEW_FAVE_MAX + '" placeholder="The one who stole the book…" value="' + esc(r.faveCharacter) + '"' +
    (names.length ? ' list="rev-fave-list"' : '') + '>' +
    (names.length ? '<datalist id="rev-fave-list">' + names.map(n => '<option value="' + esc(n) + '">').join('') + '</datalist>' : '') +
    '</div>' +
    '<div class="field"><label>Format</label><div class="rev-fmt-pick">' +
    fmtBtn('audio', 'Audio') + fmtBtn('physical', 'Physical') + fmtBtn('ebook', 'Ebook') + '</div></div>' +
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
  return { loved: g('rev-loved'), didntLand: g('rev-didnt'), whoFor: g('rev-who'),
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
  // Format pick: single-select segmented buttons; tapping the
  // active one again clears the pick back to unmarked.
  let fmt = reviewFormatOf(book);
  sheet.querySelectorAll('[data-rev-fmt]').forEach(btn => btn.addEventListener('click', () => {
    const key = btn.getAttribute('data-rev-fmt');
    fmt = (fmt === key) ? '' : key;
    sheet.querySelectorAll('[data-rev-fmt]').forEach(b => {
      const on = b.getAttribute('data-rev-fmt') === fmt;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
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
  const paras = [rv.loved, rv.didnt_land, rv.who_for].filter(Boolean);
  const gated = rv.spoiler && !revealed;
  return '<div class="rev-ccard" data-rev-author="' + esc(rv.author_id || '') + '">' +
    '<div class="rev-chead">' + avatar + '<b>' + esc(name) + '</b>' +
    (rv.handle ? '<span class="rev-handle">@' + esc(rv.handle) + '</span>' : '') + '</div>' +
    reviewHeaderHTML() +
    '<div class="rev-jgrid-top">' +
    (book && typeof coverHTML === 'function' ? coverHTML(book, 'rev-jcover') : '') +
    '<div class="rev-jright">' + reviewFactsHTML(f) +
    reviewRatingPanelHTML(rating, spice, 'Their rating') + '</div></div>' +
    (rv.fave_character ? '<div class="rev-jrow2 rev-jrow2-solo">' + reviewFaveHTML(rv.fave_character) + '</div>' : '') +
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
    '<p class="note" style="margin-top:0">Leave your review while it’s fresh — what you loved, what didn’t land, who it’s for. It’s just for you unless you choose to share it with your Circle.</p>' +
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
      const ta = document.getElementById('rev-loved');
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
    loved: r.loved, didntLand: r.didntLand, whoFor: r.whoFor,
    spoiler: r.spoiler,
  };
}
/* The prose piece as the journal prints it: the three fields in
 * order, empties skipped, NO labels — the template's review panel
 * is one flowing text, and the export matches the in-app page. */
export function reviewCardParagraphs(model) {
  if (!model) return [];
  return [model.loved, model.didntLand, model.whoFor].filter(Boolean);
}
/* Word-boundary truncation for the card's last visible line. */
export function reviewEllipsize(text, max) {
  const t = String(text || '');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + '…';
}

/* Canvas vector helpers for the exported journal card (private). */
function cvDrawHeart(x, cx, cy, size, fill, stroke, lw) {
  x.save();
  x.translate(cx, cy);
  x.beginPath();
  x.moveTo(0, size * 0.48);
  x.bezierCurveTo(-size * 0.9, -size * 0.08, -size * 0.85, -size * 0.78, 0, -size * 0.25);
  x.bezierCurveTo(size * 0.85, -size * 0.78, size * 0.9, -size * 0.08, 0, size * 0.48);
  x.closePath();
  if (fill) { x.fillStyle = fill; x.fill(); }
  if (stroke) { x.strokeStyle = stroke; x.lineWidth = lw || 3; x.lineJoin = 'round'; x.stroke(); }
  x.restore();
}

function cvDrawSparkle(x, cx, cy, r, fill, stroke, lw) {
  x.save();
  x.translate(cx, cy);
  x.beginPath();
  const ir = r * 0.26;
  for (let i = 0; i < 8; i++) {
    const rad = (i % 2 === 0) ? r : ir;
    const a = (i * Math.PI) / 4 - Math.PI / 2;
    if (i === 0) x.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
    else x.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
  }
  x.closePath();
  if (fill) { x.fillStyle = fill; x.fill(); }
  if (stroke) { x.strokeStyle = stroke; x.lineWidth = lw || 2.5; x.lineJoin = 'round'; x.stroke(); }
  x.restore();
}

function cvDrawStar(x, cx, cy, outerR, filled, borderColor) {
  const innerR = outerR * 0.46;
  x.save();
  x.translate(cx, cy);
  x.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = (i % 2 === 0) ? outerR : innerR;
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    if (i === 0) x.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
    else x.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
  }
  x.closePath();
  if (filled) {
    x.shadowColor = 'rgba(233, 161, 59, 0.55)';
    x.shadowBlur = 18;
    const g = x.createLinearGradient(0, -outerR, 0, outerR);
    g.addColorStop(0, '#fff2a6');
    g.addColorStop(0.55, '#ffd452');
    g.addColorStop(1, '#e8a229');
    x.fillStyle = g;
    x.fill();
    x.shadowBlur = 0;
  } else {
    x.fillStyle = '#fffdf8';
    x.fill();
  }
  x.strokeStyle = borderColor;
  x.lineWidth = 4;
  x.lineJoin = 'round';
  x.stroke();
  x.restore();
}

function cvDrawBookStack(x, ox, oy, side, ink) {
  x.save();
  x.strokeStyle = ink;
  x.lineWidth = 3.2;
  x.lineJoin = 'round';
  x.lineCap = 'round';
  if (side === 'left') {
    cvDrawHeart(x, ox + 26, oy + 12, 22, '#f2b8cf', ink, 2.8);
    x.beginPath();
    x.moveTo(ox + 58, oy + 12); x.lineTo(ox + 64, oy + 2);
    x.moveTo(ox + 70, oy + 22); x.lineTo(ox + 80, oy + 16);
    x.moveTo(ox + 72, oy + 36); x.lineTo(ox + 82, oy + 38);
    x.stroke();
    // Single cozy book
    x.beginPath(); x.moveTo(ox, oy + 52); x.lineTo(ox + 66, oy + 43); x.lineTo(ox + 94, oy + 58); x.lineTo(ox + 28, oy + 68); x.closePath();
    x.fillStyle = '#fff9ee'; x.fill(); x.stroke();
    x.beginPath(); x.moveTo(ox, oy + 52); x.lineTo(ox, oy + 72); x.lineTo(ox + 28, oy + 88); x.lineTo(ox + 28, oy + 68); x.closePath();
    x.fillStyle = '#c8d6b8'; x.fill(); x.stroke();
    x.beginPath(); x.moveTo(ox + 28, oy + 68); x.lineTo(ox + 94, oy + 58); x.lineTo(ox + 94, oy + 78); x.lineTo(ox + 28, oy + 88); x.closePath();
    x.fillStyle = '#fffdf8'; x.fill(); x.stroke();
  } else {
    const layers = [
      { dx: 0, dy: 52, w: 68, h: 16, col: '#e8c48e' },
      { dx: 8, dy: 31, w: 62, h: 16, col: '#c7d9ea' },
      { dx: 16, dy: 10, w: 56, h: 16, col: '#eab9cc' },
    ];
    layers.forEach(l => {
      const lx = ox + l.dx, ly = oy + l.dy;
      x.beginPath(); x.moveTo(lx, ly); x.lineTo(lx + l.w, ly - 8); x.lineTo(lx + l.w + 26, ly + 5); x.lineTo(lx + 26, ly + 13); x.closePath();
      x.fillStyle = '#fff9ee'; x.fill(); x.stroke();
      x.beginPath(); x.moveTo(lx, ly); x.lineTo(lx, ly + l.h); x.lineTo(lx + 26, ly + l.h + 13); x.lineTo(lx + 26, ly + 13); x.closePath();
      x.fillStyle = l.col; x.fill(); x.stroke();
      x.beginPath(); x.moveTo(lx + 26, ly + 13); x.lineTo(lx + l.w + 26, ly + 5); x.lineTo(lx + l.w + 26, ly + l.h + 5); x.lineTo(lx + 26, ly + l.h + 13); x.closePath();
      x.fillStyle = '#fffdf8'; x.fill(); x.stroke();
    });
    cvDrawHeart(x, ox + 58, oy + 2, 18, '#f2b8cf', ink, 2.5);
  }
  x.restore();
}

function cvDrawFormatIcon(x, key, cx, cy, ink) {
  x.save();
  x.translate(cx, cy);
  x.strokeStyle = ink;
  x.lineWidth = 3.8;
  x.lineCap = 'round';
  x.lineJoin = 'round';
  if (key === 'audio') {
    x.beginPath(); x.arc(0, -2, 22, Math.PI, 0, false); x.stroke();
    x.fillStyle = '#6f666c';
    cvRoundRect(x, -29, -4, 14, 24, 6); x.fill(); x.stroke();
    cvRoundRect(x, 15, -4, 14, 24, 6); x.fill(); x.stroke();
    x.lineWidth = 2.8;
    x.beginPath();
    x.moveTo(-40, -6); x.lineTo(-34, -3); x.moveTo(-40, 8); x.lineTo(-34, 8);
    x.moveTo(40, -6); x.lineTo(34, -3); x.moveTo(40, 8); x.lineTo(34, 8);
    x.stroke();
  } else if (key === 'physical') {
    x.rotate(-0.18);
    x.fillStyle = '#e5a6b8';
    cvRoundRect(x, -22, -26, 44, 52, 5); x.fill(); x.stroke();
    x.fillStyle = '#d48299';
    cvRoundRect(x, -22, -26, 11, 52, 4); x.fill(); x.stroke();
    x.fillStyle = '#fffdf6';
    x.fillRect(-19, 18, 39, 8); x.strokeRect(-19, 18, 39, 8);
  } else {
    x.fillStyle = '#c8c4bc';
    cvRoundRect(x, -22, -28, 44, 56, 7); x.fill(); x.stroke();
    x.fillStyle = '#fffdf8';
    cvRoundRect(x, -16, -21, 32, 37, 2); x.fill(); x.stroke();
    x.fillStyle = ink;
    x.beginPath(); x.arc(0, 22, 2.2, 0, Math.PI * 2); x.fill();
    x.lineWidth = 2.2; x.strokeStyle = 'rgba(47,34,27,0.35)';
    x.beginPath();
    x.moveTo(-10, -12); x.lineTo(10, -12);
    x.moveTo(-10, -4); x.lineTo(10, -4);
    x.moveTo(-10, 4); x.lineTo(4, 4);
    x.stroke();
    x.strokeStyle = ink; x.lineWidth = 2.8;
    x.beginPath();
    x.moveTo(-34, -10); x.lineTo(-28, -7); x.moveTo(-34, 4); x.lineTo(-28, 4);
    x.moveTo(34, -10); x.lineTo(28, -7); x.moveTo(34, 4); x.lineTo(28, 4);
    x.stroke();
  }
  x.restore();
}

function cvDrawSprig(x, ox, oy, ink) {
  x.save();
  x.translate(ox, oy);
  x.strokeStyle = ink;
  x.lineWidth = 2.8;
  x.lineCap = 'round';
  x.lineJoin = 'round';
  cvDrawSparkle(x, 12, 16, 13, '#fffdf8', ink, 2.5);
  cvDrawSparkle(x, 2, 34, 8, '#fffdf8', ink, 2.2);
  x.beginPath();
  x.moveTo(46, 48);
  x.quadraticCurveTo(68, 28, 102, 10);
  x.stroke();
  const leaves = [
    [60, 34, -0.9], [74, 24, -0.75], [88, 16, -0.6],
    [66, 36, 0.25], [82, 26, 0.3],
  ];
  leaves.forEach(([lx, ly, ang]) => {
    x.save();
    x.translate(lx, ly);
    x.rotate(ang);
    x.beginPath();
    x.moveTo(0, 0);
    x.quadraticCurveTo(10, -10, 22, -2);
    x.quadraticCurveTo(12, 8, 0, 0);
    x.fillStyle = '#d3dfc2';
    x.fill();
    x.stroke();
    x.restore();
  });
  x.restore();
}

/* The export card redrawn as the illustrated reading-journal template:
 * cream paper, pastel panels with crisp ink outlines, tall cover beside
 * stacked Facts (fill-in underlines) + glowing stars, illustrated format
 * icons with bold red X, inner fave-character highlight pill, botanical
 * sprig, and ruled review lines. Fixed keepsake palette; shared cardFooter
 * (ADR-010); anonymous by decision. */
export async function drawReviewCard(book) {
  const model = reviewCardModel(book);
  if (!model) return null;
  const W = 1080, H = 1920;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const x = cv.getContext('2d');
  if (!x) return null;
  const PAPER = '#fdf7eb', PANEL = '#fffdf8', BORDER = '#46352c', INK = '#2f221b',
    MUT = '#7d6858', ROSE = '#d86c97', RED = '#d62f26', PURPLE = '#9152cf',
    RULE = '#d8cbb4';
  const TINTS = { facts: '#fae6ee', rating: '#eaf0dc', format: '#e5eef9', fave: '#efe5fa' };
  const MX = 56, CW = W - MX * 2, GAP = 22, BOTTOM = 1776;
  const img = (typeof loadCoverImage === 'function') ? await loadCoverImage(book.cover) : null;
  const panel = (px, py, pw, ph, fill, r) => {
    const rad = r || 28;
    x.fillStyle = fill;
    cvRoundRect(x, px, py, pw, ph, rad); x.fill();
    x.strokeStyle = BORDER; x.lineWidth = 3.5;
    cvRoundRect(x, px, py, pw, ph, rad); x.stroke();
  };
  const paint = (withCover) => {
    x.fillStyle = PAPER; x.fillRect(0, 0, W, H);
    /* Header: blush pill behind bold BOOK REVIEW, flanked by vector book
     * stacks, over a curved swoop line + centered pink heart. */
    x.save();
    x.fillStyle = '#f8e2ea';
    cvRoundRect(x, W / 2 - 332, 62, 664, 96, 48); x.fill();
    x.restore();
    x.textAlign = 'center';
    try { x.letterSpacing = '6px'; } catch (e) {}
    x.fillStyle = INK; x.font = '900 74px Inter, system-ui, sans-serif';
    x.fillText('BOOK REVIEW', W / 2, 136);
    try { x.letterSpacing = '0px'; } catch (e) {}
    cvDrawBookStack(x, MX + 6, 62, 'left', BORDER);
    cvDrawBookStack(x, W - MX - 112, 64, 'right', BORDER);
    x.strokeStyle = 'rgba(70, 53, 44, 0.45)'; x.lineWidth = 3;
    x.beginPath(); x.moveTo(W / 2 - 220, 192); x.quadraticCurveTo(W / 2 - 120, 200, W / 2 - 36, 188); x.stroke();
    x.beginPath(); x.moveTo(W / 2 + 220, 192); x.quadraticCurveTo(W / 2 + 120, 200, W / 2 + 36, 188); x.stroke();
    cvDrawHeart(x, W / 2, 191, 24, '#f2b8cf', BORDER, 3);
    let y = 232;
    if (model.spoiler) {
      const label = '⚠ SPOILERS';
      x.font = '700 30px Inter, system-ui, sans-serif';
      const tw = x.measureText(label).width + 54;
      x.fillStyle = 'rgba(216,108,151,.18)';
      cvRoundRect(x, (W - tw) / 2, y - 30, tw, 48, 24); x.fill();
      x.fillStyle = ROSE;
      x.fillText(label, W / 2, y + 4);
      y += 46;
    }
    /* Top 2-column grid: tall cover spans BOTH Facts + My Rating. */
    const topY = y + 8, covW = 372, covH = 588;
    const rx = MX + covW + GAP, rw = W - MX - rx;
    if (withCover && img) {
      x.save();
      x.shadowColor = 'rgba(47, 34, 27, 0.22)'; x.shadowBlur = 22; x.shadowOffsetY = 10;
      x.fillStyle = PANEL;
      cvRoundRect(x, MX, topY, covW, covH, 20); x.fill();
      x.restore();
      x.save();
      cvRoundRect(x, MX, topY, covW, covH, 20); x.clip();
      const s = Math.max(covW / img.width, covH / img.height);
      const dw = img.width * s, dh = img.height * s;
      x.drawImage(img, MX - (dw - covW) / 2, topY - (dh - covH) / 2, dw, dh);
      x.restore();
      x.strokeStyle = BORDER; x.lineWidth = 3.5;
      cvRoundRect(x, MX, topY, covW, covH, 20); x.stroke();
    } else {
      panel(MX, topY, covW, covH, PANEL, 20);
      x.fillStyle = ROSE; x.font = '150px "Playfair Display", Georgia, serif';
      x.fillText('❝', MX + covW / 2, topY + 280);
      x.fillStyle = MUT; x.font = 'italic 32px "Playfair Display", Georgia, serif';
      cvWrap(x, model.title, covW - 56).slice(0, 3).forEach((t, i) => x.fillText(t, MX + covW / 2, topY + 350 + i * 44));
    }
    /* Right top: Facts panel with fill-in underlines + corner hearts. */
    const factsH = 376;
    panel(rx, topY, rw, factsH, TINTS.facts);
    const facts = [['Title', model.title], ['Author', model.authors], ['Genre', model.genre],
      ['Pages', model.pages ? String(model.pages) : ''], ['Published', model.published]].filter(r => r[1]);
    x.textAlign = 'left';
    let fy = topY + 64;
    const rowStep = facts.length >= 5 ? 68 : 74;
    for (const [label, value] of facts) {
      x.fillStyle = INK; x.font = '600 28px Inter, system-ui, sans-serif';
      const lw = x.measureText(label + ':').width;
      x.fillText(label + ':', rx + 26, fy);
      const vx = rx + 38 + lw, vr = rx + rw - 26;
      x.strokeStyle = 'rgba(70, 53, 44, 0.35)'; x.lineWidth = 2.2;
      x.beginPath(); x.moveTo(vx, fy + 8); x.lineTo(vr, fy + 8); x.stroke();
      x.font = 'italic 600 32px "Playfair Display", Georgia, serif';
      const avail = vr - vx - 6;
      let v = value;
      while (v.length > 4 && x.measureText(v).width > avail) v = reviewEllipsize(v, v.length - 4);
      x.fillText(v, vx + 4, fy);
      fy += rowStep;
    }
    cvDrawHeart(x, rx + rw - 38, topY + factsH - 54, 15, 'rgba(216,108,151,0.55)', null, 0);
    cvDrawHeart(x, rx + rw - 66, topY + factsH - 28, 21, 'rgba(216,108,151,0.4)', null, 0);
    /* Right bottom: My Rating panel with glowing vector stars + sparkles. */
    const rateY = topY + factsH + GAP, rateH = covH - factsH - GAP;
    panel(rx, rateY, rw, rateH, TINTS.rating);
    x.fillStyle = INK; x.font = '700 26px Inter, system-ui, sans-serif';
    x.fillText('MY RATING:', rx + 26, rateY + 46);
    const n = Math.max(0, Math.min(5, Math.round(model.rating)));
    const starY = model.spice > 0 ? rateY + 100 : rateY + 114;
    const starR = 32, starStep = 78;
    const firstStarX = rx + rw / 2 - starStep * 2;
    for (let i = 0; i < 5; i++) {
      cvDrawStar(x, firstStarX + i * starStep, starY, starR, i < n, BORDER);
    }
    cvDrawSparkle(x, rx + 50, starY - 12, 13, '#fffdf8', BORDER, 2.2);
    cvDrawSparkle(x, rx + 34, starY + 20, 9, '#fffdf8', BORDER, 2);
    cvDrawSparkle(x, rx + rw - 50, starY - 12, 13, '#fffdf8', BORDER, 2.2);
    cvDrawSparkle(x, rx + rw - 34, starY + 20, 9, '#fffdf8', BORDER, 2);
    if (model.spice > 0) {
      x.textAlign = 'center';
      x.font = '32px system-ui, sans-serif';
      x.fillText('🌶️'.repeat(Math.min(5, Math.round(model.spice))), rx + rw / 2, rateY + rateH - 22);
      x.textAlign = 'left';
    }
    y = topY + covH + GAP;
    /* Row 2: Illustrated format ticks + centered fave-character pill. */
    const rowH = 218;
    const fmtW = model.faveCharacter ? 532 : CW;
    panel(MX, y, fmtW, rowH, TINTS.format);
    const cells = [['audio', 'AUDIO'], ['physical', 'PHYSICAL'], ['ebook', 'EBOOK']];
    const cellW = fmtW / 3;
    cells.forEach(([key, label], i) => {
      const cx = MX + cellW * i + cellW / 2;
      cvDrawFormatIcon(x, key, cx, y + 66, BORDER);
      x.textAlign = 'center';
      x.fillStyle = INK; x.font = '700 22px Inter, system-ui, sans-serif';
      x.fillText(label, cx, y + 128);
      x.fillStyle = '#fffdf8';
      x.fillRect(cx - 21, y + 144, 42, 42);
      x.strokeStyle = BORDER; x.lineWidth = 3.2;
      x.strokeRect(cx - 21, y + 144, 42, 42);
      if (model.format === key) {
        x.save();
        x.strokeStyle = RED; x.lineWidth = 8.5; x.lineCap = 'round';
        x.beginPath();
        x.moveTo(cx - 20, y + 144); x.lineTo(cx + 22, y + 188);
        x.moveTo(cx + 22, y + 144); x.lineTo(cx - 20, y + 188);
        x.stroke();
        x.restore();
      }
    });
    x.textAlign = 'left';
    if (model.faveCharacter) {
      const px = MX + fmtW + GAP, pw = W - MX - px;
      panel(px, y, pw, rowH, TINTS.fave);
      x.fillStyle = INK; x.font = '700 25px Inter, system-ui, sans-serif';
      x.fillText('FAVE CHARACTER:', px + 26, y + 48);
      // Inner cream highlight pill with flanking pink hearts
      const pillX = px + 22, pillY = y + 68, pillW = pw - 44, pillH = rowH - 92;
      x.fillStyle = 'rgba(255, 253, 248, 0.78)';
      cvRoundRect(x, pillX, pillY, pillW, pillH, 20); x.fill();
      cvDrawHeart(x, pillX + 26, pillY + pillH / 2, 20, '#f2b8cf', BORDER, 2.5);
      cvDrawHeart(x, pillX + pillW - 26, pillY + pillH / 2, 20, '#f2b8cf', BORDER, 2.5);
      x.textAlign = 'center';
      x.fillStyle = PURPLE;
      const maxNameW = pillW - 92;
      let fvSize = 46;
      x.font = 'italic 700 ' + fvSize + 'px "Playfair Display", Georgia, serif';
      let fLines = cvWrap(x, model.faveCharacter, maxNameW);
      if (fLines.length > 2) {
        fvSize = 36;
        x.font = 'italic 700 ' + fvSize + 'px "Playfair Display", Georgia, serif';
        fLines = cvWrap(x, model.faveCharacter, maxNameW).slice(0, 2);
      }
      const lineStep = fvSize * 1.16;
      const baseY = pillY + pillH / 2 + fvSize * 0.32 - ((fLines.length - 1) * lineStep) / 2;
      fLines.forEach((ln, idx) => x.fillText(idx === 1 && cvWrap(x, model.faveCharacter, maxNameW).length > 2 ? reviewEllipsize(ln, ln.length - 1) : ln, pillX + pillW / 2, baseY + idx * lineStep));
      x.textAlign = 'left';
    }
    y += rowH + GAP;
    /* The review itself, on crisp ruled notebook lines with corner sprig. */
    panel(MX, y, CW, BOTTOM - y, PANEL);
    x.fillStyle = INK; x.font = '700 28px Inter, system-ui, sans-serif';
    x.fillText('MY REVIEW:', MX + 28, y + 52);
    cvDrawSprig(x, W - MX - 140, y + 10, BORDER);
    const LINE_H = 56;
    const firstRule = y + 106;
    x.strokeStyle = RULE; x.lineWidth = 2;
    for (let ry = firstRule; ry < BOTTOM - 26; ry += LINE_H) {
      x.beginPath(); x.moveTo(MX + 28, ry); x.lineTo(W - MX - 28, ry); x.stroke();
    }
    x.fillStyle = INK; x.font = '40px Georgia, serif';
    let ly = firstRule - 10;
    const paras = reviewCardParagraphs(model);
    for (let pi = 0; pi < paras.length; pi++) {
      if (pi > 0) ly += LINE_H; // one blank notebook line between paragraphs
      const lines = cvWrap(x, paras[pi], CW - 56);
      for (let li = 0; li < lines.length; li++) {
        if (ly > BOTTOM - 26) break;
        let t = lines[li];
        const isLastFittable = ly + LINE_H > BOTTOM - 26;
        if ((li < lines.length - 1 || pi < paras.length - 1) && isLastFittable) t = reviewEllipsize(t, 44);
        x.fillText(t, MX + 28, ly);
        ly += LINE_H;
        if (isLastFittable) break;
      }
      if (ly > BOTTOM - 26) break;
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
window.REVIEW_FAVE_MAX = REVIEW_FAVE_MAX;
window.REVIEW_FORMATS = REVIEW_FORMATS;
window.REVIEW_OFFER_KEY = REVIEW_OFFER_KEY;
window.reviewOf = reviewOf;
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
window.reviewEllipsize = reviewEllipsize;
window.drawReviewCard = drawReviewCard;
window.shareReviewCard = shareReviewCard;
