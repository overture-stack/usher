-- The settings gain the longest externalId a registration or the EGO import accepts. An instance may
-- cap it below the platform's 128 characters, to match a column a data service keeps the id in. A
-- store holding settings, which its first run has seeded, takes the default now, as 0020 gave it the
-- step-up's defaults. A store holding none is seeded with every setting by its first run, after the
-- migrations, so it takes no row here. The row is a change made by the system, with no actor.
ALTER TABLE settings DROP CONSTRAINT settings_name_check;

ALTER TABLE settings ADD CONSTRAINT settings_name_check CHECK (name IN (
  'backChannelLogout', 'eventSource', 'externalIdMaximumLength', 'firstUser', 'grantAutoAccept',
  'grantRateThreshold', 'grantRules', 'heartbeatMilliseconds', 'issuer', 'noticePageLimit',
  'noticeRereadMilliseconds', 'retentionGraceSeconds', 'retentionMarginSeconds',
  'selfGrantMaximumLifetimeSeconds', 'signInTokenMaximumLifetimeSeconds', 'stepUpLevel',
  'stepUpWindowSeconds', 'streamLimitPerAudience', 'streamMaximumLifetimeSeconds', 'streamQueueLimit',
  'submitterCategory', 'tokenLifetimeSeconds'
));

SELECT set_config('usher.actor_type', 'system', true), set_config('usher.actor_id', '', true);

INSERT INTO settings (name, value, changed_at)
SELECT name, value, now()
  FROM (VALUES
    ('externalIdMaximumLength', '128'::jsonb)
  ) AS defaults (name, value)
  WHERE EXISTS (SELECT 1 FROM settings);
