-- Contact.displayName: the full name exactly as a channel or a member gave it.
-- "fullName" stops being generated (first + last) and becomes a plain column
-- that two triggers keep: it is displayName when set, else first + last. The
-- triggers cover every writer (ORM, raw SQL merge, an old app version during a
-- rolling deploy) in the same statement.
--
-- One transaction. No table or index rewrite: DROP EXPRESSION keeps the stored
-- values, and the "idx_contact_workspace_full_name_md5" index stays valid.
-- Needs PostgreSQL 13 or newer (DROP EXPRESSION); it stops here on older ones.
--
-- LOGICAL REPLICATION: DDL is not replicated and logical apply does not fire
-- ordinary triggers. Pause the subscription, migrate the subscriber, then the
-- publisher, check the publication publishes "displayName" and "fullName"
-- (a column list does not pick up new columns), resume, then compare
-- "fullName" on both sides. Physical replicas need nothing.
DO $$
BEGIN
  IF current_setting('server_version_num')::int < 130000 THEN
    RAISE EXCEPTION 'Contact.displayName needs PostgreSQL 13 or newer (found %); upgrade the database before migrating.', current_setting('server_version');
  END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "Contact" ADD COLUMN "displayName" text;--> statement-breakpoint
ALTER TABLE "Contact" ALTER COLUMN "fullName" DROP EXPRESSION;--> statement-breakpoint
-- When a channel event last said whether the contact follows the business.
ALTER TABLE "ContactInbox" ADD COLUMN "followsBusinessObservedAt" timestamp(6) with time zone;--> statement-breakpoint
-- Marks an UPDATE that names "displayName" in its SET list (even with the same
-- value): the next trigger then knows the full name was sent on purpose. The
-- marker is the old "fullName" plus chr(1), a value no writer produces.
CREATE FUNCTION public.contact_mark_display_name_write() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  NEW."fullName" := COALESCE(OLD."fullName", '') || chr(1);
  RETURN NEW;
END
$$;--> statement-breakpoint
-- Applies the name rules and computes "fullName"; whatever a writer sent for
-- "fullName" is replaced.
--   * first or last name really changed and the full name was not sent: the
--     stored full name is dropped, first + last shows
--   * full name sent (even with the same parts): it is kept
--   * full name empty or blank: stored as NULL, first + last shows
CREATE FUNCTION public.contact_compute_full_name() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW."fullName" IS DISTINCT FROM COALESCE(OLD."fullName", '') || chr(1)
    AND (NEW."firstName", NEW."lastName") IS DISTINCT FROM (OLD."firstName", OLD."lastName")
  THEN
    NEW."displayName" := NULL;
  END IF;
  NEW."displayName" := NULLIF(btrim(NEW."displayName"), '');
  NEW."fullName" := COALESCE(
    NEW."displayName",
    CASE
      WHEN NEW."firstName" IS NULL THEN NEW."lastName"
      WHEN NEW."lastName" IS NULL THEN NEW."firstName"
      ELSE NEW."firstName" || ' ' || NEW."lastName"
    END
  );
  RETURN NEW;
END
$$;--> statement-breakpoint
-- PostgreSQL fires triggers of one kind in name order, and the compute trigger
-- must run after the mark trigger: keep the "1" / "2" in the names.
CREATE TRIGGER "Contact_1_mark_display_name" BEFORE UPDATE OF "displayName" ON "Contact"
  FOR EACH ROW EXECUTE FUNCTION public.contact_mark_display_name_write();--> statement-breakpoint
CREATE TRIGGER "Contact_2_compute_full_name" BEFORE INSERT OR UPDATE OF "firstName", "lastName", "displayName", "fullName" ON "Contact"
  FOR EACH ROW EXECUTE FUNCTION public.contact_compute_full_name();
