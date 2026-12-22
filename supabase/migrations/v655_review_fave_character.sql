-- v655 — Book reviews: the Fave Character field (journal restyle,
-- spec: docs/book-review-spec.md, restyle addendum 2026-12-22).
--
-- The journal-template restyle gives the review page a Fave
-- Character panel, so the review gains one more field. Like the
-- three text fields, the working copy lives on the book record
-- (books.data.review.faveCharacter) and roams with book sync; this
-- migration only extends the SHARE PROJECTION so a shared review
-- can carry the name to the Circle:
--
-- - book_reviews gains fave_character (text, capped at 200
--   characters by CHECK — a name, not an essay).
--
-- - review_project() gains a p_fave parameter. The old five-arg
--   signature is DROPPED first: a create-or-replace under a new
--   argument list would leave BOTH signatures standing as
--   overloads, and PostgREST calls would go ambiguous. After this
--   migration there is exactly one review_project. The new door
--   treats the name exactly like the other fields: trimmed,
--   capped (over-cap raises 'review too long'), and passed through
--   the same v550 'bio'-lane screen before anything is stored —
--   a screen hit refuses the share, never the private review.
--
-- - circle_reviews_for_book() returns fave_character in each card,
--   so the Circle's journal card can fill its Fave Character panel.
--   Its gates do not change at all.
--
-- - Grants follow the v654 lesson, stated again because it bit
--   once: EXECUTE is revoked from PUBLIC and from ANON BY NAME
--   (default privileges grant anon per-role; a revoke from public
--   alone does not strip it) and granted to authenticated only.
--
-- Pre-v655 clients calling the new six-arg door get the
-- missing-function shape and fail quiet (share row hides, private
-- review unaffected) — the round-1 posture, unchanged.

alter table public.book_reviews
  add column if not exists fave_character text not null default ''
    check (char_length(fave_character) <= 200);

-- ---------- the write door (new signature) ----------

-- Drop the five-arg door BEFORE replacing it: same name, new
-- argument list would otherwise stand as a second overload.
drop function if exists public.review_project(text, text, text, text, boolean);

-- Project my review of one of my own books into the share table.
-- The client names its own book by id and sends the review it
-- already saved locally; the server owns the key and the screen.
-- Answers: 'ok', 'refused' (the screen — the share is refused, the
-- private review is untouched). Validation failures raise honest
-- errors — they are all facts about the CALLER's own book and
-- review, never about anyone else.
create or replace function public.review_project(p_book_id text, p_loved text, p_didnt_land text, p_who_for text, p_spoiler boolean, p_fave text)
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
  v_fave text := btrim(coalesce(p_fave, ''));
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
     or char_length(v_fave) > 200
  then raise exception 'review too long'; end if;
  if v_loved = '' and v_didnt = '' and v_who = '' then raise exception 'empty review'; end if;
  -- The v550 slur screen ('bio' lane: whole-token), per field. A
  -- hit refuses the share with a generic shape; the term is never
  -- echoed back.
  if (v_loved <> '' and public.handle_screen_hit(v_loved, 'bio') is not null)
     or (v_didnt <> '' and public.handle_screen_hit(v_didnt, 'bio') is not null)
     or (v_who <> '' and public.handle_screen_hit(v_who, 'bio') is not null)
     or (v_fave <> '' and public.handle_screen_hit(v_fave, 'bio') is not null)
  then return 'refused'; end if;

  v_key := public.marginalia_book_key(v_row.data, v_row.isbn);

  insert into public.book_reviews (owner_id, book_key, book_id, loved, didnt_land, who_for, spoiler, shared, fave_character)
  values (v_uid, v_key, p_book_id, v_loved, v_didnt, v_who, coalesce(p_spoiler, false), true, v_fave)
  on conflict (owner_id, book_key) do update
    set book_id = excluded.book_id,
        loved = excluded.loved,
        didnt_land = excluded.didnt_land,
        who_for = excluded.who_for,
        spoiler = excluded.spoiler,
        shared = true,
        fave_character = excluded.fave_character,
        updated_at = now();
  return 'ok';
end;
$$;
revoke all on function public.review_project(text, text, text, text, boolean, text) from public;
revoke all on function public.review_project(text, text, text, text, boolean, text) from anon;
grant execute on function public.review_project(text, text, text, text, boolean, text) to authenticated;

-- ---------- the read door (payload gains the fave name) ----------

-- The shared reviews my Circle has left on one of MY books. The
-- caller names their own copy; the server computes the key and
-- composes the gates (see v654's header — unchanged). Returns a
-- jsonb array of {author_id, handle, first_name, avatar_id, loved,
-- didnt_land, who_for, spoiler, fave_character, my_rating, spice,
-- updated_at} newest first. Anything not returned does not exist
-- as far as the payload is concerned: no count, no placeholder, no
-- error shape distinguishing "reviews exist but are gated" from
-- "no reviews".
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
             r.loved, r.didnt_land, r.who_for, r.spoiler, r.fave_character, r.updated_at,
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
