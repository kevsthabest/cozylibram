# Book Review + Shareable Review Card — Spec

Date: 2026-12-22 · Status: draft for the User's approval · Seat: Builder

## Origin

The User shared a BookTok review post (a star rating plus a structured
written take: what worked, the one honest critique, who it's for) and
asked for "something like this to review completed books with" — scope
ruled the same day: v1 private review **plus a shareable review card
for Circle, exportable as an image card**.

## The gap

A finished book today carries a personal star rating, a spice rating,
and freeform notes — but no review as its own artifact. The only
"review" in the app is the Goodreads import column, which lands as
plain notes. This spec adds the missing artifact and its two exits:
in-Circle sharing and an exported image card.

## Shape

### The review

- One review per user per book, written from the book modal.
- Fields, mirroring the BookTok format that prompted this:
  - **What I loved** — free text, optional.
  - **What didn't land** — free text, optional.
  - **Who it's for** — free text, optional.
  - **Spoiler flag** — author-set, default off (see Sharing).
- The star rating and spice rating are the book's existing ratings —
  the review *shows* them; it does not duplicate or re-ask them.
- A review exists when any of the three text fields is non-empty.
  Every field is optional; an empty review is no review.
- Marking a book finished offers "Add your review" once, dismissibly.
  Nothing gates on it — a review is a keepsake, not homework (the
  no-chore rule). The review stays editable from the book modal at any
  time after.

### Placement (decision 1 — recommendation: Details tab)

The review lives in the book modal's **Details** tab, directly under
the ratings: it is the owner's verdict on the whole book, and Details
is the verdict surface. The Notes tab keeps Marginalia (in-progress
thoughts) undisturbed.

### Storage

- New table `book_reviews`: owner, book id, the three text fields,
  spoiler flag, created/updated timestamps.
- Row-level security: own-rows only, following the posture of the
  other user-detail tables; the review syncs like every other user
  detail (ADR-006).
- Circle reads never touch the table directly — they go through a
  gated reader in the Marginalia style (fail-closed; returns a review
  only when it is shared *and* the book is Circle-visible to the
  caller under `circle_book_visible`).

### Sharing to Circle (decision 2 — recommendation: publish-only)

- Private by default. Sharing is an explicit per-review toggle —
  "Share to Circle" — never implied by the book being on a visible
  shelf.
- A shared review appears to Circle members as a review card: cover,
  title/author, stars, spice, the three fields, and the reviewer's
  handle.
- A spoiler-flagged review renders blurred behind a tap-to-reveal in
  Circle, and the exported card prints a "spoilers" tag.
- Unsharing retracts it fully; pair-verification (both-sides
  assertions: member sees it, non-member doesn't, unshare retracts)
  is part of the definition of done, per the standing pair rule.
- **v1 is publish-only: no comments, no replies.** Reactions are
  follow-up scope, not v1. Open-ended book talk stays parked behind
  its own safety work — this is a one-way card, deliberately narrower.

### Exportable card (decision 3 — recommendation: anonymous)

- A canvas card in the existing share system (the Reader Portrait /
  Wrapped pattern): cover, title/author, stars, spice, the three
  prompts (gracefully truncated), spoiler tag when flagged.
- Branding per ADR-010: the shared `cardFooter` (app icon + wordmark),
  no URL, no QR, no second footer implementation.
- Export carries **no name and no handle by default** — a card in the
  wild is a keepsake, not an identity leak. (The in-Circle card shows
  the handle; that's what Circle is for.)
- Export runs through the standard share/download flow the other
  cards use.

## Gates and definition of done

- The migration + gated reader ship behind a Security Advisor PASS,
  with posture pins for the new table and reader in the security
  suites (the v649–v653 pattern).
- Full CI serial run at zero baseline; version allocated as
  origin/main+1 at composition; "live" claimed only after the deployed
  version is read back from production.
- Pair-verification for the Circle surface (above) before merge.
- Phone check (360px) of the modal review section and the card
  preview before handoff, per the design QA bar.

## Out of scope

- Comments, replies, or any discussion thread on a review.
- Public (non-Circle) posting, or any path back from an exported card.
- Backfilling reviews from imported Goodreads text — imports keep
  landing as notes; a review is written in the app.
- Review prompts for unfinished books. Reviews are for completed
  books; Marginalia already covers the in-progress case.

## Restyle addendum (2026-12-22)

Round 1 shipped (PR #430, app v652, migration v654) with the review
as a settings-style form. The User then shared the actual BookTok
artifact — a reading-journal template page — and ruled: design it
like that instead, fave character included. This addendum records
what round 2 changes; everything above that it does not mention
stands unchanged.

- **The resting state is a journal page, not a form.** Header
  ("Book review" + one heart divider — two decorative elements,
  the restraint bar), the book's real cover beside a facts panel
  (Title / Author / Genre / Pages / Published, all pulled from the
  book's own metadata, rows omitted when the book has no value),
  a MY RATING panel with the existing stars rendered large, a
  format tick row (Audio / Physical / Ebook), a Fave Character
  panel, and a MY REVIEW panel on ruled lines where the three
  fields render as one flowing prose piece — no sub-labels.
- **Nothing new is asked.** The facts come from the book record;
  the format pre-ticks from the book's format field. Hard
  constraint, the User's words: the review flow asks nothing
  about tropes or triggers.
- **Editing moves to a sheet** (the shared swipe-to-dismiss
  pattern): the three text fields, a Fave character input (free
  text, with the book's character names as suggestions), the
  format pick, and the spoiler + Share-to-Circle toggles. Save
  commits the whole form; the share projection follows with
  round 1's refusal/failure handling.
- **Fave Character** is one new optional field on the review
  (`book.review.faveCharacter`, 200-char cap). Migration **v655**
  adds the `fave_character` column to the projection and replaces
  `review_project` with a six-arg door — the five-arg signature
  is dropped, never left standing as an overload — screening the
  name through the same 'bio' lane; the gated reader returns it
  in the card payload. Revokes name PUBLIC and ANON explicitly,
  per the v654 gate lesson. Pre-v655 the client fails quiet
  exactly as it did pre-v654.
- **Circle cards render the same journal page**, read-only, with
  the author's header instead of buttons. The format row is
  omitted there: the author's format pick is not projected, and
  ticking the viewer's format on the author's card would
  misattribute it.
- **The export card is redrawn as the template itself** — fixed
  cream-paper palette (a keepsake artifact carries its own
  colours; the in-app page tints from the active theme instead),
  same panels, ruled review panel, shared ADR-010 footer,
  anonymous as before.
- Version v653. Gates as round 1: Advisor PASS on v655 before
  merge, the User's word for the apply, pair re-verification
  after.
