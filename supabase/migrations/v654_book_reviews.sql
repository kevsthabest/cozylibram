-- v654 — Book reviews (spec: docs/book-review-spec.md): a finished
-- book's structured verdict — what I loved / what didn't land / who
-- it's for, plus an author-set spoiler flag — with two exits: an
-- opt-in share to the reader's Circle, and an exported image card
-- (client-side canvas; no server surface at all).
--
-- The design, and the claims it does and does not make:
--
-- - THE WORKING COPY IS THE BOOK RECORD. The review the owner
--   writes lives on their own book object (books.data.review) and
--   roams with ordinary book sync, like the rating, the spice and
--   the notes already do — offline-first, editable anywhere, never
--   dependent on this migration existing. THIS table is only the
--   share projection: the copy Circle members are allowed to see.
--   A row exists exactly while the review is shared; retracting
--   deletes the row, it does not flag it.
--
-- - READS EXIST ONLY THROUGH THE GATED READER. There is
--   deliberately NO select policy for friends on book_reviews: any
--   direct table read would bypass the composition below. The only
--   read door is circle_reviews_for_book(), which serves a review
--   only when ALL of these hold at call time: the row is shared;
--   the author still owns a copy of the same book (the feature key,
--   computed server-side from both copies — the client never
--   supplies a key to the reader) whose own status passes
--   circle_book_visible(author, status, owned) for this viewer
--   (accepted link, share_library, hidden_shelves, blocks — the
--   shelf gates govern reviews exactly as they govern shelves);
--   and no block stands in either direction (belt over the link
--   sever, as in marginalia). Deleting every copy withdraws the
--   review from friends; it persists, unserved, until the author
--   retracts or re-shares. The one SELECT policy on the table is
--   the admins' (is_admin(), the Observatory's read); writes are
--   RPC-only (INSERT/UPDATE/DELETE grants revoked).
--
-- - THE WRITE DOOR OWNS THE KEY AND THE SCREEN. review_project()
--   names the author's own book by id; the server computes the
--   feature key from that copy (marginalia_book_key — the ISBN-13-
--   normalized toy_book_key both social features share), so writer
--   and reader always agree on which book a review belongs to, and
--   a projection can only ever attach to a book the author owns.
--   Before anything is stored, each field passes the v550 slur
--   screen (handle_screen_hit, 'bio' lane — whole-token, the
--   profile-bio lane marginalia uses); a hit refuses the SHARE
--   with a generic 'refused' that never echoes the term — the
--   owner's private review on their book record is untouched,
--   because the screen governs what reaches other readers, not
--   what a reader writes for herself.
--
-- - THE SPOILER FLAG IS A COURTESY GATE, NOT A SECURITY GATE —
--   stated plainly, the marginalia position/content bound in this
--   feature's shape: a shared review's text IS in the reader's
--   payload (there is no position to gate it behind — a review is
--   about the whole book). The flag tells the client to render the
--   fields blurred behind a tap-to-reveal, which prevents
--   accidental reading; it does not keep the text from a determined
--   recipient, and nothing here claims otherwise. The author sets
--   it because the author knows what their review gives away.
--
-- - CAPS ARE EXACT, NOT RACED. Projection takes a per-author
--   advisory transaction lock (the v527 discipline) before the
--   upsert. Fields are capped at 2000 characters each by CHECK and
--   re-checked in the door; the reader returns at most 50 reviews
--   for a book.
--
-- - RATINGS ARE READ FROM THE AUTHOR'S COPY, NEVER COPIED. The
--   reader payload carries the author's star/spice as parsed from
--   their own book row at call time (marginalia_num's guarded
--   parse — books.data is client-written free-form jsonb), so the
--   card can never disagree with the author's shelf, and the
--   projection stores no rating that could go stale or be forged
--   independently of the copy it describes.

create table if not exists public.book_reviews (
  owner_id uuid not null references auth.users (id) on delete cascade,
  book_key text not null,
  book_id text not null,
  loved text not null default '' check (char_length(loved) <= 2000),
  didnt_land text not null default '' check (char_length(didnt_land) <= 2000),
  who_for text not null default '' check (char_length(who_for) <= 2000),
  spoiler boolean not null default false,
  shared boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, book_key)
);
create index if not exists book_reviews_key_idx
  on public.book_reviews (book_key);

alter table public.book_reviews enable row level security;

-- Reads exist only through circle_reviews_for_book() and the admin
-- policy below. Direct writes are revoked so no PostgREST path can
-- bypass the projection door; SELECT stays granted but is row-gated
-- by the lone admin policy — a non-admin's direct select returns
-- zero rows.
revoke insert, update, delete on public.book_reviews from authenticated;
revoke all on public.book_reviews from anon;

-- The Observatory's read (and the only SELECT policy on the table).
drop policy if exists "admins read book reviews" on public.book_reviews;
create policy "admins read book reviews" on public.book_reviews
  for select
  using (is_admin());

-- (Deliberately NO other policies: review_project(),
-- review_retract() and circle_reviews_for_book() are the only
-- doors, and the read door composes the shelf gates.)

-- ---------- the write door ----------

-- Project my review of one of my own books into the share table.
-- The client names its own book by id and sends the review it
-- already saved locally; the server owns the key and the screen.
-- Answers: 'ok', 'refused' (the screen — the share is refused, the
-- private review is untouched). Validation failures raise honest
-- errors — they are all facts about the CALLER's own book and
-- review, never about anyone else.
create or replace function public.review_project(p_book_id text, p_loved text, p_didnt_land text, p_who_for text, p_spoiler boolean)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row record;
  v_key text;
  v_loved text := btrim(coalesce(p_loved, ''));
  v_didnt text := btrim(coalesce(p_didnt_land, ''));
  v_who text := btrim(coalesce(p_who_for, ''));
begin
  if v_uid is null then raise exception 'not signed in'; end if;
  -- One author's writes are serialised (the v527 discipline).
  perform pg_advisory_xact_lock(hashtextextended('book_review:' || v_uid::text, 0));
  -- The book must be the author's own (the server owns the key).
  select b.book_id, b.isbn, b.data into v_row
    from public.books b
   where b.user_id = v_uid and b.book_id = p_book_id;
  if not found then raise exception 'no such book'; end if;
  if btrim(coalesce(v_row.data ->> 'title', '')) = '' then raise exception 'no such book'; end if;

  if char_length(v_loved) > 2000 or char_length(v_didnt) > 2000 or char_length(v_who) > 2000
  then raise exception 'review too long'; end if;
  if v_loved = '' and v_didnt = '' and v_who = '' then raise exception 'empty review'; end if;
  -- The v550 slur screen ('bio' lane: whole-token), per field. A
  -- hit refuses the share with a generic shape; the term is never
  -- echoed back.
  if (v_loved <> '' and public.handle_screen_hit(v_loved, 'bio') is not null)
     or (v_didnt <> '' and public.handle_screen_hit(v_didnt, 'bio') is not null)
     or (v_who <> '' and public.handle_screen_hit(v_who, 'bio') is not null)
  then return 'refused'; end if;

  v_key := public.marginalia_book_key(v_row.data, v_row.isbn);

  insert into public.book_reviews (owner_id, book_key, book_id, loved, didnt_land, who_for, spoiler, shared)
  values (v_uid, v_key, p_book_id, v_loved, v_didnt, v_who, coalesce(p_spoiler, false), true)
  on conflict (owner_id, book_key) do update
    set book_id = excluded.book_id,
        loved = excluded.loved,
        didnt_land = excluded.didnt_land,
        who_for = excluded.who_for,
        spoiler = excluded.spoiler,
        shared = true,
        updated_at = now();
  return 'ok';
end;
$$;
revoke all on function public.review_project(text, text, text, text, boolean) from public;
revoke all on function public.review_project(text, text, text, text, boolean) from anon;
grant execute on function public.review_project(text, text, text, text, boolean) to authenticated;

-- Retract my review's projection for one of my own books (unshare,
-- or the review was deleted). Always 'ok': whether a row existed is
-- the caller's own business only. Retraction is a delete, not a
-- flag — an unshared review leaves nothing in the share table.
create or replace function public.review_retract(p_book_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row record;
begin
  if v_uid is null then raise exception 'not signed in'; end if;
  -- The same serialisation as review_project: a cross-device
  -- project/retract race must not leave a retracted row standing.
  perform pg_advisory_xact_lock(hashtextextended('book_review:' || v_uid::text, 0));
  select b.book_id, b.isbn, b.data into v_row
    from public.books b
   where b.user_id = v_uid and b.book_id = p_book_id;
  if not found then return 'ok'; end if;
  delete from public.book_reviews
   where owner_id = v_uid
     and book_key = public.marginalia_book_key(v_row.data, v_row.isbn);
  return 'ok';
end;
$$;
revoke all on function public.review_retract(text) from public;
revoke all on function public.review_retract(text) from anon;
grant execute on function public.review_retract(text) to authenticated;

-- ---------- the read door (shelf-gate composed) ----------

-- The shared reviews my Circle has left on one of MY books. The
-- caller names their own copy; the server computes the key and
-- composes the gates (see header). Returns a jsonb array of
-- {author_id, handle, first_name, avatar_id, loved, didnt_land,
-- who_for, spoiler, my_rating, spice, updated_at} newest first.
-- Anything not returned does not exist as far as the payload is
-- concerned: no count, no placeholder, no error shape
-- distinguishing "reviews exist but are gated" from "no reviews".
create or replace function public.circle_reviews_for_book(p_book_id text)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row record;
  v_key text;
begin
  if v_uid is null then raise exception 'not signed in'; end if;
  select b.book_id, b.isbn, b.data into v_row
    from public.books b
   where b.user_id = v_uid and b.book_id = p_book_id;
  if not found then raise exception 'no such book'; end if;
  if btrim(coalesce(v_row.data ->> 'title', '')) = '' then raise exception 'no such book'; end if;

  v_key := public.marginalia_book_key(v_row.data, v_row.isbn);

  return coalesce((
    select jsonb_agg(row_to_json(t) order by t.updated_at desc)
    from (
      select r.owner_id as author_id,
             p.handle, p.first_name, p.avatar_id,
             r.loved, r.didnt_land, r.who_for, r.spoiler, r.updated_at,
             (select public.marginalia_num(ab.data, 'myRating')
                from public.books ab
               where ab.user_id = r.owner_id
                 and public.marginalia_book_key(ab.data, ab.isbn) = v_key
               order by (ab.data ->> 'status' = 'read') desc
               limit 1) as my_rating,
             (select public.marginalia_num(ab.data -> 'ratings', 'spice')
                from public.books ab
               where ab.user_id = r.owner_id
                 and public.marginalia_book_key(ab.data, ab.isbn) = v_key
               order by (ab.data ->> 'status' = 'read') desc
               limit 1) as spice
        from public.book_reviews r
        join public.profiles p on p.user_id = r.owner_id
       where r.book_key = v_key
         and r.shared
         and r.owner_id <> v_uid
         -- The author's matched copy is visible to me through the
         -- shelf gates (link + share_library + hidden_shelves +
         -- blocks + the copy still exists), composed per copy like
         -- the marginalia gate.
         and exists (
           select 1 from public.books ab
            where ab.user_id = r.owner_id
              and public.marginalia_book_key(ab.data, ab.isbn) = v_key
              and public.circle_book_visible(r.owner_id, ab.data ->> 'status', ab.data ->> 'owned')
         )
         -- No block in either direction (belt over the link sever
         -- + the visibility helper's own blocked branch).
         and not exists (
           select 1 from public.blocks bl
            where (bl.blocker_id = v_uid and bl.blocked_id = r.owner_id)
               or (bl.blocker_id = r.owner_id and bl.blocked_id = v_uid)
         )
       order by r.updated_at desc
       limit 50
    ) t
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.circle_reviews_for_book(text) from public;
revoke all on function public.circle_reviews_for_book(text) from anon;
grant execute on function public.circle_reviews_for_book(text) to authenticated;
