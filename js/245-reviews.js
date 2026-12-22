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
 */

/* ES MODULE (ES-modules migration, bridge-everything pass): this file is
   a real ES module — loaded via <script type="module"> in index.html.
   Its public surface is exported in place and republished on window by
   the compatibility bridge at the bottom of this file, so classic
   scripts keep resolving the same globals. See
   docs/es-modules-migration-plan.md (§3–§4) for the pattern. */

export const REVIEW_FIELD_MAX = 2000;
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
 * updatedAt } — every field optional in the wild, so reads
 * normalize rather than trust. */
export function reviewOf(book) {
  const r = book && book.review;
  if (!r || typeof r !== 'object') return null;
  const out = {
    loved: String(r.loved || '').trim(),
    didntLand: String(r.didntLand || '').trim(),
    whoFor: String(r.whoFor || '').trim(),
    spoiler: !!r.spoiler,
    shared: !!r.shared,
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
      p_who_for: r.whoFor, p_spoiler: r.spoiler,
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

/* ---------- my review: the modal editor ---------- */

export function reviewEditorHTML(book) {
  const r = reviewOf(book) || { loved: '', didntLand: '', whoFor: '', spoiler: false, shared: false };
  const has = !!reviewOf(book);
  return '<div class="field m-card rev-card"><label>' + icon('star') + ' Your review</label>' +
    '<div class="field"><label for="rev-loved">What I loved</label>' +
    '<textarea id="rev-loved" rows="3" maxlength="' + REVIEW_FIELD_MAX + '" placeholder="The parts that stayed with you…">' + esc(r.loved) + '</textarea></div>' +
    '<div class="field"><label for="rev-didnt">What didn’t land</label>' +
    '<textarea id="rev-didnt" rows="3" maxlength="' + REVIEW_FIELD_MAX + '" placeholder="The one honest critique…">' + esc(r.didntLand) + '</textarea></div>' +
    '<div class="field"><label for="rev-who">Who it’s for</label>' +
    '<textarea id="rev-who" rows="2" maxlength="' + REVIEW_FIELD_MAX + '" placeholder="Readers who love…">' + esc(r.whoFor) + '</textarea></div>' +
    '<label class="rev-check"><input type="checkbox" id="rev-spoiler"' + (r.spoiler ? ' checked' : '') + '> This review contains spoilers</label>' +
    '<div class="row-flex" style="margin-top:8px">' +
    '<button class="btn sm" id="rev-save">Save review</button>' +
    (has ? '<button class="btn sm ghost" id="rev-export">' + icon('share') + ' Export card</button>' +
           '<button class="taplink" id="rev-remove">Remove review</button>' : '') +
    '</div>' +
    '<div class="rev-share" id="rev-share-row">' +
    '<label class="rev-check"><input type="checkbox" id="rev-share"' + (r.shared ? ' checked' : '') + '> Share to Circle</label>' +
    '<p class="note" style="margin:4px 0 0" id="rev-share-note">' +
    (r.shared ? 'Your Circle can see this review on this book.'
              : 'Only you can see your review. Sharing shows it to your Circle on this book — never anywhere else.') +
    '</p></div>' +
    '</div>';
}

/* Read the editor's fields off the DOM (the commit reads the live
 * inputs, like the modal's own form commit does). */
function reviewReadForm() {
  const g = id => { const el = document.getElementById(id); return el ? el.value : ''; };
  const c = id => { const el = document.getElementById(id); return !!(el && el.checked); };
  return { loved: g('rev-loved'), didntLand: g('rev-didnt'), whoFor: g('rev-who'), spoiler: c('rev-spoiler') };
}

/* Fill #m-review in the book modal: the owner's editor. The
 * section exists for finished books and for any book already
 * carrying a review (a book un-finished later keeps its review
 * reachable); every other book leaves the slot empty. */
export function fillReviewSection(book) {
  const slot = document.getElementById('m-review');
  if (!slot || !book) return;
  if (book.status !== 'read' && !reviewOf(book)) { slot.innerHTML = ''; return; }
  slot.innerHTML = reviewEditorHTML(book);
  wireReviewSection(slot, book);
  // The share row needs the server: signed out or pre-migration it
  // hides, so the toggle never promises a share that cannot land.
  const shareRow = slot.querySelector('#rev-share-row');
  if (typeof cloudUser === 'undefined' || !cloudUser) { if (shareRow) shareRow.style.display = 'none'; }
  else {
    reviewSupported().then(ok => {
      if (!document.body.contains(slot)) return;
      if (!ok && shareRow) shareRow.style.display = 'none';
      if (ok) reviewSyncProjection(book);
    });
  }
}

export function wireReviewSection(slot, book) {
  /* Async completions re-render only into THIS slot: cross-book
   * navigation replaces the modal's DOM wholesale, and painting a
   * previous book's editor into the new book's modal is the zombie
   * class the modal guards elsewhere. */
  const stillMine = () => document.body.contains(slot) && document.getElementById('m-review') === slot;
  const saveBtn = slot.querySelector('#rev-save');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const fields = reviewReadForm();
    const saved = reviewSet(book, fields);
    if (!saved) { toast('Write a line or two first — an empty review isn’t saved'); return; }
    saveLibrary();
    track('review_saved');
    toast('Review saved');
    fillReviewSection(book); // re-render: export/remove appear, share state refreshes
    if (saved.shared) reviewSyncProjection(book);
  });
  const exportBtn = slot.querySelector('#rev-export');
  if (exportBtn) exportBtn.addEventListener('click', () => shareReviewCard(book.id));
  const removeBtn = slot.querySelector('#rev-remove');
  if (removeBtn) removeBtn.addEventListener('click', async () => {
    const okRm = await confirmModal('Remove your review of “' + (book.title || 'this book') + '”?', { okLabel: 'Remove' });
    if (!okRm) return;
    const wasShared = !!(reviewOf(book) || {}).shared;
    delete book.review;
    saveLibrary();
    if (wasShared) reviewRetract(book);
    toast('Review removed');
    if (stillMine()) { fillReviewSection(book); fillCircleReviews(book); }
  });
  const shareBox = slot.querySelector('#rev-share');
  if (shareBox) shareBox.addEventListener('change', async () => {
    const want = shareBox.checked;
    shareBox.disabled = true;
    // Read the form ONCE, now: after an await the DOM may belong to
    // another book's modal, and a late re-read would write that
    // book's text into this book's review.
    const form = reviewReadForm();
    // Commit the form first, so what is projected is what is on
    // screen — never a stale saved copy under fresh text.
    const saved = reviewSet(book, Object.assign({}, form, { shared: want }));
    if (!saved) {
      shareBox.checked = false; shareBox.disabled = false;
      toast('Write your review first, then share it');
      return;
    }
    saveLibrary();
    if (!want) {
      await reviewRetract(book);
      toast('No longer shared');
      if (stillMine()) fillReviewSection(book);
      return;
    }
    const res = await reviewProject(book);
    if (res === 'ok') {
      track('review_shared');
      toast('Shared to your Circle');
    } else if (res === 'refused') {
      reviewSet(book, Object.assign({}, form, { shared: false }));
      saveLibrary();
      toast('That review couldn’t be shared — the wording tripped the same screen that guards bios and handles');
    } else {
      reviewSet(book, Object.assign({}, form, { shared: false }));
      saveLibrary();
      toast('Couldn’t reach the share just now — your review is saved privately');
    }
    if (stillMine()) fillReviewSection(book);
  });
}

/* ---------- the Circle's reviews: cards in my modal ---------- */

/* One friend's shared review as a card. Spoiler-flagged fields
 * render blurred until revealed (the courtesy gate — see header). */
export function circleReviewCardHTML(rv, revealed) {
  const profile = { user_id: rv.author_id, first_name: rv.first_name || '', last_name: '', avatar_id: rv.avatar_id || '', handle: rv.handle || '' };
  const name = (typeof friendDisplayName === 'function') ? friendDisplayName(profile, 'A reader') : (rv.handle ? '@' + rv.handle : 'A reader');
  const avatar = (typeof circAvatarHTML === 'function') ? circAvatarHTML(profile, 'c-avatar') : '';
  const rating = Number(rv.my_rating) || 0;
  const spice = Number(rv.spice) || 0;
  const bits = [];
  if (rating > 0 && typeof stars === 'function') bits.push(stars(rating));
  if (spice > 0) bits.push('<span class="rev-peppers" aria-label="Spice ' + spice + ' of 5">' + '🌶️'.repeat(Math.min(5, Math.round(spice))) + '</span>');
  const field = (label, text) => text
    ? '<div class="rev-field"><div class="rev-flabel">' + label + '</div><p>' + esc(text) + '</p></div>' : '';
  const fields = field('What they loved', rv.loved) + field('What didn’t land', rv.didnt_land) + field('Who it’s for', rv.who_for);
  const gated = rv.spoiler && !revealed;
  return '<div class="rev-ccard" data-rev-author="' + esc(rv.author_id || '') + '">' +
    '<div class="rev-chead">' + avatar + '<b>' + esc(name) + '</b>' +
    (bits.length ? '<span class="rev-bits">' + bits.join(' ') + '</span>' : '') + '</div>' +
    (rv.spoiler ? '<div class="rev-spoilertag">' + icon('warn') + ' Spoilers</div>' : '') +
    '<div class="rev-fields' + (gated ? ' rev-blur' : '') + '">' + fields + '</div>' +
    (rv.spoiler ? '<button class="taplink rev-reveal" data-rev-reveal="' + esc(rv.author_id || '') + '">' +
      (gated ? 'Reveal anyway' : 'Hide again') + '</button>' : '') +
    '</div>';
}

export function circleReviewsHTML(reviews, revealedIds) {
  if (!reviews || !reviews.length) return '';
  const rev = revealedIds || {};
  return '<div class="field m-card rev-circle"><label>' + icon('friends') + ' From your Circle</label>' +
    reviews.map(rv => circleReviewCardHTML(rv, !!rev[rv.author_id])).join('') + '</div>';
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
  paintCircleReviews(slot, reviews, {});
}
/* Render the fetched cards and wire the reveal toggles. A toggle
 * re-renders from the SAME payload — only the courtesy blur
 * changes, so revealing never refetches. */
export function paintCircleReviews(slot, reviews, revealed) {
  slot.innerHTML = circleReviewsHTML(reviews, revealed);
  if (typeof circleUpgradeAvatars === 'function') { try { circleUpgradeAvatars(slot); } catch (e) {} }
  slot.querySelectorAll('[data-rev-reveal]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.getAttribute('data-rev-reveal');
    revealed[id] = !revealed[id];
    paintCircleReviews(slot, reviews, revealed);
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
    if (typeof openBookFromEl === 'function') {
      openBookFromEl(null, book.id);
      setTimeout(() => {
        const slot = document.getElementById('m-review');
        if (slot) {
          try { slot.scrollIntoView({ block: 'center' }); } catch (e) {}
          const ta = slot.querySelector('#rev-loved');
          if (ta) { try { ta.focus({ preventScroll: true }); } catch (e) {} }
        }
      }, 350);
    }
  });
}

/* ---------- the export card ---------- */

/* The card's content model (pure): the book's own facts + the
 * review, exactly as the card prints them. Anonymous by decision —
 * no name, no handle, ever. */
export function reviewCardModel(book) {
  const r = reviewOf(book);
  if (!book || !r) return null;
  return {
    title: String(book.title || 'Untitled'),
    authors: (book.authors || []).join(', ') || 'Unknown author',
    rating: Number(book.myRating) || 0,
    spice: Number((book.ratings || {}).spice) || 0,
    loved: r.loved, didntLand: r.didntLand, whoFor: r.whoFor,
    spoiler: r.spoiler,
  };
}
export function reviewCardSections(model) {
  if (!model) return [];
  const out = [];
  if (model.loved) out.push({ label: 'WHAT I LOVED', text: model.loved });
  if (model.didntLand) out.push({ label: 'WHAT DIDN’T LAND', text: model.didntLand });
  if (model.whoFor) out.push({ label: 'WHO IT’S FOR', text: model.whoFor });
  return out;
}
/* Word-boundary truncation for the card's last visible line. */
export function reviewEllipsize(text, max) {
  const t = String(text || '');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + '…';
}

export async function drawReviewCard(book) {
  const model = reviewCardModel(book);
  if (!model) return null;
  const W = 1080, H = 1920;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const x = cv.getContext('2d');
  if (!x) return null;
  const ink = '#f6eff8', mut = '#b9a8c6', acc = '#e5648e', gold = '#e5b86a';
  const img = (typeof loadCoverImage === 'function') ? await loadCoverImage(book.cover) : null;
  const paint = (withCover) => {
    const bg = x.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#2b1535'); bg.addColorStop(1, '#100a16');
    x.fillStyle = bg; x.fillRect(0, 0, W, H);
    const glow = x.createRadialGradient(W / 2, 300, 40, W / 2, 300, 700);
    glow.addColorStop(0, 'rgba(229,100,142,.20)'); glow.addColorStop(1, 'rgba(229,100,142,0)');
    x.fillStyle = glow; x.fillRect(0, 0, W, H);
    x.textAlign = 'center';
    try { x.letterSpacing = '14px'; } catch (e) {}
    x.fillStyle = mut; x.font = '38px system-ui, sans-serif';
    x.fillText('MY REVIEW', W / 2, 128);
    try { x.letterSpacing = '0px'; } catch (e) {}
    let y = 176;
    if (model.spoiler) {
      const label = '⚠ SPOILERS';
      x.font = '600 34px system-ui, sans-serif';
      const tw = x.measureText(label).width + 56;
      x.fillStyle = 'rgba(229,100,142,.22)';
      cvRoundRect(x, (W - tw) / 2, y - 36, tw, 54, 27); x.fill();
      x.fillStyle = acc;
      x.fillText(label, W / 2, y + 4);
      y += 44;
    }
    if (withCover && img) {
      const cw = 400, ch = 600, cx = (W - cw) / 2, cy = y + 16;
      x.save();
      x.shadowColor = 'rgba(0,0,0,.55)'; x.shadowBlur = 50; x.shadowOffsetY = 20;
      cvRoundRect(x, cx, cy, cw, ch, 22);
      x.clip();
      const s = Math.max(cw / img.width, ch / img.height);
      const dw = img.width * s, dh = img.height * s;
      x.drawImage(img, cx - (dw - cw) / 2, cy - (dh - ch) / 2, dw, dh);
      x.restore();
      y = cy + ch + 88;
    } else {
      x.fillStyle = 'rgba(229,100,142,.16)'; x.font = '220px Georgia, serif';
      x.fillText('❝', W / 2, y + 300);
      y += 420;
    }
    x.fillStyle = ink; x.font = 'bold 62px Georgia, serif';
    cvWrap(x, model.title, W - 180).slice(0, 2).forEach(t => { x.fillText(t, W / 2, y); y += 76; });
    x.fillStyle = mut; x.font = '40px system-ui, sans-serif';
    cvWrap(x, model.authors, W - 220).slice(0, 1).forEach(t => { x.fillText(t, W / 2, y); y += 54; });
    y += 18;
    const bits = [];
    if (model.rating > 0) {
      const n = Math.max(0, Math.min(5, Math.round(model.rating)));
      bits.push('★'.repeat(n) + '☆'.repeat(5 - n));
    }
    if (model.spice > 0) bits.push('🌶️'.repeat(Math.min(5, Math.round(model.spice))));
    if (bits.length) {
      x.fillStyle = gold; x.font = '50px system-ui, sans-serif';
      x.fillText(bits.join('   '), W / 2, y); y += 78;
    }
    /* The three prompts share what room is left above the footer:
     * each section takes its lines in order, and whatever does not
     * fit ends on an ellipsized line — graceful truncation, never
     * an overflow into the footer. */
    const BOTTOM = 1755, LINE_H = 56, LABEL_H = 46, GAP = 30;
    x.textAlign = 'left';
    for (const sec of reviewCardSections(model)) {
      if (y + LABEL_H + LINE_H > BOTTOM) break;
      try { x.letterSpacing = '6px'; } catch (e) {}
      x.fillStyle = acc; x.font = '600 30px system-ui, sans-serif';
      x.fillText(sec.label, 90, y + 30);
      try { x.letterSpacing = '0px'; } catch (e) {}
      y += LABEL_H;
      x.fillStyle = ink; x.font = '42px Georgia, serif';
      let lines = cvWrap(x, sec.text, W - 180);
      const allow = Math.floor((BOTTOM - y) / LINE_H);
      if (lines.length > allow) {
        lines = lines.slice(0, Math.max(1, allow));
        lines[lines.length - 1] = reviewEllipsize(lines[lines.length - 1], 40);
      }
      lines.forEach(t => { x.fillText(t, 90, y + 40); y += LINE_H; });
      y += GAP;
      if (y > BOTTOM) break;
    }
    x.textAlign = 'center';
    cardFooter(x, W);
  };
  paint(!!img);
  if (img) {
    // Remote covers taint the canvas unless they're CORS-clean —
    // detect and fall back to the typographic card (js/170's rule).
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
window.REVIEW_OFFER_KEY = REVIEW_OFFER_KEY;
window.reviewOf = reviewOf;
window.reviewExists = reviewExists;
window.reviewSet = reviewSet;
window.reviewSupported = reviewSupported;
window.reviewProject = reviewProject;
window.reviewRetract = reviewRetract;
window.reviewSyncProjection = reviewSyncProjection;
window.circleReviewsFetch = circleReviewsFetch;
window.reviewEditorHTML = reviewEditorHTML;
window.fillReviewSection = fillReviewSection;
window.wireReviewSection = wireReviewSection;
window.circleReviewCardHTML = circleReviewCardHTML;
window.circleReviewsHTML = circleReviewsHTML;
window.fillCircleReviews = fillCircleReviews;
window.paintCircleReviews = paintCircleReviews;
window.reviewOfferSeen = reviewOfferSeen;
window.reviewOfferMark = reviewOfferMark;
window.maybeReviewOffer = maybeReviewOffer;
window.reviewCardModel = reviewCardModel;
window.reviewCardSections = reviewCardSections;
window.reviewEllipsize = reviewEllipsize;
window.drawReviewCard = drawReviewCard;
window.shareReviewCard = shareReviewCard;
