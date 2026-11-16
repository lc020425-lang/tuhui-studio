-- Draw retention v2: serialize a new favorite against the cleaner's row lock.
-- The API checks visibility before inserting, in a separate DB statement.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE OR REPLACE FUNCTION public.draw_guard_live_favorite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM public."GeneratedImage" WHERE id=NEW."imageId" AND lifecycle <> 'discarded' AND status='completed' FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Image is no longer available for favorites' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS draw_guard_live_favorite ON public."GalleryFavorite";
CREATE TRIGGER draw_guard_live_favorite BEFORE INSERT OR UPDATE OF "imageId" ON public."GalleryFavorite" FOR EACH ROW EXECUTE FUNCTION public.draw_guard_live_favorite();
COMMIT;
