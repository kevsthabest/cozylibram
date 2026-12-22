-- v656 — Book reviews: ONE review text (spec:
-- docs/book-review-spec.md, round-3 addendum 2026-12-22).
--
-- The journal page always rendered the review as one flowing
-- prose piece; the three prompts (loved / didn't land / who it's
-- for) existed only in the editor and in this projection. The
-- User's ruling: the prompts go away — "just have the review
-- section" — so the review becomes a single text everywhere,
-- and this migration collapses the projection to match:
--
-- - book_reviews gains review_text (capped at 6000 characters by
--   CHECK — the same total ceiling the three 2000-char fields
--   had together), is BACKFILLED from the three columns
--   (paragraph-join: the fields in order, empties skipped,
--   separated by a blank line — exactly how the journal page and
--   the export card already printed them, so a shared review
--   reads identically the day before and the day after), and
--   only THEN are loved / didnt_land / who_for dropped. The
--   ordering matters: backfill before drop, or the words are
--   gone.
--
-- - review_project() is replaced by a four-arg door
--   (p_book_id, p_text, p_spoiler, p_fave). The six-arg door is
--   DROPPED first — a create-or-replace under a new argument
--   list would leave both signatures standing as overloads, and
--   PostgREST calls would go ambiguous. After this migration
--   there is exactly one review_project. The text is treated
--   exactly like the fields it replaces: trimmed, capped
--   (over-cap raises 'review too long'), empty raises 'empty
--   review', and screened through the same v550 'bio' lane
--   before anything is stored — a hit refuses the SHARE, never
--   the private review. The fave name keeps its own screen and
--   cap, unchanged from v655.
--
-- - circle_reviews_for_book() returns review_text in place of
--   the three fields. Its gates do not change at all.
--
-- - Grants follow the standing lesson: EXECUTE is revoked from
--   PUBLIC and from ANON BY NAME (default privileges grant anon
--   per-role; a revoke from public alone does not strip it) and
--   granted to authenticated only.
--
-- Pre-v656 clients calling the new four-arg door get the
-- missing-function shape and fail quiet (share row hides,
-- private review unaffected) — the standing posture, unchanged.
-- The working copy on the book record is untouched by this
-- migration entirely: round-3 clients carry review.text there
-- and fold legacy three-field records into it on read.

alter table public.book_reviews
  add column if not exists review_text text not null default ''
    check (char_length(review_text) <= 6000);

-- Backfill BEFORE the drop: the three fields become one text,
-- paragraph-joined in the order the journal page printed them
-- (loved, then what didn't land, then who it's for), empties
-- skipped — concat_ws ignores NULLs, which is exactly the join.
update public.book_reviews
   set review_text = btrim(concat_ws(E'\n\n',
         nullif(btrim(loved), ''),
         nullif(btrim(didnt_land), ''),
         nullif(btrim(who_for), '')))
 where loved <> '' or didnt_land <> '' or who_for <> '';

alter table public.book_reviews
  drop column if exists loved,
  drop column if exists didnt_land,
  drop column if exists who_for;

-- ---------- the write door (new signature) ----------

-- Drop the six-arg door BEFORE replacing it: same name, new
-- argument list would otherwise stand as a second overload.
drop function if exists public.review_project(text, text, text, text, boolean, text);

-- Project my review of one of my own books into the share table.
-- The client names its own book by id and sends the review it
-- already saved locally; the server owns the key and the screen.
-- Answers: 'ok', 'refused' (the screen — the share is refused, the
-- private review is untouched). Validation failures raise honest
-- errors — they are all facts about the CALLER's own book and
-- review, never about anyone else.
create or replace function public.review_project(p_book_id text, p_text text, p_spoiler boolean, p_fave text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row record;
  v_key text;
  v_text text := btrim(coalesce(p_text, ''));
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

  if char_length(v_text) > 6000 or char_length(v_fave) > 200
  then raise exception 'review too long'; end if;
  if v_text = '' then raise exception 'empty review'; end if;
  -- The v550 slur screen ('bio' lane: whole-token) on the text
  -- and the fave name. A hit refuses the share with a generic
  -- shape; the term is never echoed back.
  if (v_text <> '' and public.handle_screen_hit(v_text, 'bio') is not null)
     or (v_fave <> '' and public.handle_screen_hit(v_fave, 'bio') is not null)
  then return 'refused'; end if;

  v_key := public.marginalia_book_key(v_row.data, v_row.isbn);

  insert into public.book_reviews (owner_id, book_key, book_id, review_text, spoiler, shared, fave_character)
  values (v_uid, v_key, p_book_id, v_text, coalesce(p_spoiler, false), true, v_fave)
  on conflict (owner_id, book_key) do update
    set book_id = excluded.book_id,
        review_text = excluded.review_text,
        spoiler = excluded.spoiler,
        shared = true,
        fave_character = excluded.fave_character,
        updated_at = now();
  return 'ok';
end;
$$;
revoke all on function public.review_project(text, text, boolean, text) from public;
revoke all on function public.review_project(text, text, boolean, text) from anon;
grant execute on function public.review_project(text, text, boolean, text) to authenticated;

-- ---------- the read door (payload carries the one text) ----------

-- The shared reviews my Circle has left on one of MY books. The
-- caller names their own copy; the server computes the key and
-- composes the gates (see v654's header — unchanged). Returns a
-- jsonb array of {author_id, handle, first_name, avatar_id,
-- review_text, spoiler, fave_character, my_rating, spice,
-- updated_at} newest first. Anything not returned does not exist
-- as far as the payload is concerned: no count, no placeholder,
-- no error shape distinguishing "reviews exist but are gated"
-- from "no reviews".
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
             r.review_text, r.spoiler, r.fave_character, r.updated_at,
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
