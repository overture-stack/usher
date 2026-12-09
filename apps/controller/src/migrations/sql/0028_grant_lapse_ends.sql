-- A grant its holder never answers lapses fourteen days after it was given, and a grant on its terms
-- or the retirement of its resource may then end it, as a grant on its terms ends one that expired.
-- The lapse itself is never stored: whether a grant has lapsed is computed from when it was given and
-- the clock, so no column records it. Only the end a lapsed grant is given is stored, and until now
-- the store refused to end a grant that had not expired.

ALTER TABLE grants DROP CONSTRAINT grants_ended_after_expiry;

-- A grant ends no earlier than it was given.
ALTER TABLE grants ADD CONSTRAINT grants_ended_after_grant
  CHECK (ended_at IS NULL OR ended_at >= granted_at);

-- Only a person's grant they never answered may end before its expiry, since only such a grant
-- lapses, and a lapsed grant confers nothing, so ending it early takes nothing from anyone. A grant
-- its holder answered, and a group's grant, which no one answers and which never lapses, end only
-- once they have expired, as before. The rule keeps its name, since it keeps the part of the old
-- check that still holds.
CREATE FUNCTION keep_answered_grant_until_expiry() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT
AS $$
BEGIN
  IF (NEW.expires_at IS NULL OR NEW.ended_at < NEW.expires_at)
     AND (NEW.holder_user_id IS NULL OR EXISTS (
       SELECT 1 FROM grant_decisions answer
        WHERE answer.grant_id = NEW.id AND answer.user_id = NEW.holder_user_id
     )) THEN
    RAISE EXCEPTION 'a grant its holder answered, or a group holds, ends only once it has expired'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'grants_ended_after_expiry';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER keep_answered_grant_until_expiry BEFORE UPDATE ON grants
  FOR EACH ROW WHEN (NEW.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at)
  EXECUTE FUNCTION keep_answered_grant_until_expiry();

-- A retired resource holds no live grant: one neither revoked, nor ended, nor expired. An ended grant
-- is not live even before its expiry, such as a lapsed grant that retirement ends.
CREATE OR REPLACE FUNCTION holds_live_grant_while_retired(resource uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path FROM CURRENT
AS $$
  SELECT EXISTS (
    SELECT 1 FROM resources retired JOIN grants held ON held.resource_id = retired.id
     WHERE retired.id = resource
       AND retired.retired_at IS NOT NULL
       AND held.revoked_at IS NULL
       AND held.ended_at IS NULL
       AND (held.expires_at IS NULL OR held.expires_at > now())
  );
$$;
