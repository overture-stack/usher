-- A resource gains a setting deciding whether its curators reach its staged records, those placed at
-- no level, which `global.unmarked` names. Its owners reach them always, and its curators only where
-- the setting is on, which a resource holds off unless its registration turns it on. A resource
-- registered before this migration holds it off. The Controller's role may set that column alone, and a
-- change to it writes a baseline notice, as a change of a resource's base tier does, since it changes
-- what a curator's tokens reach and every Bridge must drop the ones it holds.
ALTER TABLE resources ADD COLUMN curators_reach_staged_records boolean NOT NULL DEFAULT false;

GRANT UPDATE (curators_reach_staged_records) ON resources TO :"runtime_role";

-- The function writing a resource change's notices, as 0002 defined it, with one branch added: a
-- change of the setting writes the baseline notice.
CREATE OR REPLACE FUNCTION notify_resource_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT
AS $$
BEGIN
  IF NEW.suppressed AND NOT OLD.suppressed THEN
    PERFORM write_category_notices(ARRAY[NEW.external_id]);
  END IF;
  IF OLD.suppressed AND NOT NEW.suppressed THEN
    PERFORM write_notice('baseline');
  END IF;
  IF OLD.base_tier IS DISTINCT FROM NEW.base_tier THEN
    PERFORM write_notice('baseline');
  END IF;
  IF OLD.curators_reach_staged_records IS DISTINCT FROM NEW.curators_reach_staged_records THEN
    PERFORM write_notice('baseline');
  END IF;
  IF OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL THEN
    PERFORM write_category_notices(ARRAY[NEW.external_id]);
    PERFORM write_served_resources_notices(
      ARRAY(SELECT application_id FROM application_resources WHERE resource_id = NEW.id)
    );
  END IF;
  IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS NULL THEN
    PERFORM write_notice('baseline');
  END IF;
  IF OLD.external_id IS DISTINCT FROM NEW.external_id THEN
    PERFORM write_category_notices(ARRAY[OLD.external_id, NEW.external_id]);
  END IF;
  RETURN NULL;
END
$$;

-- The submitter category no longer defaults to `global.unmarked`, the staged records, which no submitter
-- grant names: a stored value of it is replaced by none, so an instance seeded at the earlier default would
-- otherwise read its settings as broken. The row is a change made by the system, with no actor, which the
-- settings' change record shows as one. It changes nothing a token holds, so it writes no notice. A store
-- holding no settings is seeded by its first run, after the migrations, so it takes no row here.
SELECT set_config('usher.actor_type', 'system', true), set_config('usher.actor_id', '', true);

UPDATE settings SET value = 'null'::jsonb, changed_at = now(), changed_by = NULL
 WHERE name = 'submitterCategory'
   AND value = '"global.unmarked"'::jsonb;
