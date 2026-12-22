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
