-- Grant rules name the global categories an instance has registered, and never `global.unmarked`: the
-- staged records, which only a resource's owners, and its curators where it allows them, reach. Stored
-- rules naming it, as the earlier default did, are replaced by none, so an instance shares nothing by rule
-- until it registers its categories and writes rules naming them. The row is a change made by the system,
-- with no actor, and the settings' own trigger writes the baseline notice with it. A store holding no
-- settings is seeded by its first run, after the migrations, so it takes no row here.
SELECT set_config('usher.actor_type', 'system', true), set_config('usher.actor_id', '', true);

UPDATE settings SET value = '[]'::jsonb, changed_at = now(), changed_by = NULL
 WHERE name = 'grantRules'
   AND jsonb_path_exists(value, '$[*].resources[*].categories[*] ? (@.name == "global.unmarked")');
