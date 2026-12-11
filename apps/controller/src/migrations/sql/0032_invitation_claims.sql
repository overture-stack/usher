-- An invitation is written for a person who holds no account with the invited address yet, and becomes the grants it
-- promises once an account holding that address, verified, claims it. One invitation promises every grant of one
-- call, one per record category, so its categories are held in a table of their own, in the order the call named
-- them; the invitation's own record_category_id and field_category_id stay empty. An invitation promising a grant on
-- the whole resource has no category rows.
--
-- The invitation's row is deleted, with its categories, once its grants are written: the grants carry the history.
CREATE TABLE invitation_categories (
  invitation_id uuid NOT NULL REFERENCES invitations ON DELETE RESTRICT,
  category_id uuid NOT NULL REFERENCES categories ON DELETE RESTRICT,
  -- Where the call named the category, from 0, which the grants are written and refused in.
  position integer NOT NULL CHECK (position >= 0),
  PRIMARY KEY (invitation_id, category_id),
  CONSTRAINT invitation_categories_position_key UNIQUE (invitation_id, position)
);

CREATE INDEX invitation_categories_category_id ON invitation_categories (category_id);

CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON invitation_categories
  FOR EACH ROW EXECUTE FUNCTION record_change();

-- A resource's own category is promised on that resource alone, as it is offered, granted and named by an invitation's
-- own columns (migration 0003): the category is share-locked, so it cannot move to another resource while the row
-- naming it is written, and a move of the category is refused while an invitation of another resource names it.
CREATE FUNCTION confine_invitation_categories() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT
AS $$
BEGIN
  PERFORM 1 FROM categories WHERE id = NEW.category_id FOR SHARE;
  IF EXISTS (
    SELECT 1 FROM categories category JOIN invitations invitation ON invitation.id = NEW.invitation_id
     WHERE category.id = NEW.category_id AND category.resource_id IS NOT NULL AND category.resource_id <> invitation.resource_id
  ) THEN
    RAISE EXCEPTION 'a resource''s own category is named on that resource alone'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'categories_confined_to_their_resource';
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER confine_categories AFTER INSERT OR UPDATE ON invitation_categories
  FOR EACH ROW EXECUTE FUNCTION confine_invitation_categories();

CREATE OR REPLACE FUNCTION confine_category_to_its_references() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT
AS $$
BEGIN
  IF EXISTS (
       SELECT 1 FROM grants
        WHERE NEW.id IN (record_category_id, field_category_id) AND resource_id <> NEW.resource_id
     )
     OR EXISTS (
       SELECT 1 FROM invitations
        WHERE NEW.id IN (record_category_id, field_category_id) AND resource_id <> NEW.resource_id
     )
     OR EXISTS (
       SELECT 1 FROM invitation_categories link JOIN invitations invitation ON invitation.id = link.invitation_id
        WHERE link.category_id = NEW.id AND invitation.resource_id <> NEW.resource_id
     )
     OR EXISTS (
       SELECT 1 FROM resource_categories WHERE category_id = NEW.id AND resource_id <> NEW.resource_id
     ) THEN
    RAISE EXCEPTION 'a resource''s own category is named on that resource alone'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'categories_confined_to_their_resource';
  END IF;
  RETURN NULL;
END
$$;

-- The link that brings an invitee to sign in is issued by the notification unit, so an invitation holds no link
-- until then. The column stays unique, and a null never collides with another.
ALTER TABLE invitations ALTER COLUMN link_token_hash DROP NOT NULL;

-- The address of an invitation that has lapsed or been withdrawn is not kept: it is erased, and the instant is
-- recorded, so the row keeps its resource, its role and its place in the history a registration that ever held an
-- invitation keeps. The address and the instant are set together, and the store refuses erasing the address of an
-- invitation still pending: one neither withdrawn nor seven days old.
--
-- The seven days are the Controller's INVITATION_LAPSE_DAYS, copied here as 168 hours, since an interval of hours is
-- the same instant in every session time zone, as the Controller's cutoff is, where an interval of days moves with a
-- daylight-saving change. If the lapse ever becomes a setting, this check has to go, and a test of the Controller
-- fails until the two agree.
ALTER TABLE invitations ALTER COLUMN email DROP NOT NULL;

ALTER TABLE invitations ADD COLUMN address_erased_at timestamptz;

ALTER TABLE invitations ADD CONSTRAINT invitations_address_erased_together
  CHECK ((email IS NULL) = (address_erased_at IS NOT NULL));

ALTER TABLE invitations ADD CONSTRAINT invitations_address_erased_once_ended
  CHECK (address_erased_at IS NULL OR withdrawn_at IS NOT NULL OR address_erased_at >= invited_at + interval '168 hours');

-- An address is erased and never changed: the store refuses any change of it to another address, and any change of
-- the instant it was erased, which holds for every role writing, the schema's owner included.
CREATE TRIGGER keep_address BEFORE UPDATE ON invitations
  FOR EACH ROW WHEN (
    (NEW.email IS NOT NULL AND NEW.email IS DISTINCT FROM OLD.email)
    OR (OLD.address_erased_at IS NOT NULL AND NEW.address_erased_at IS DISTINCT FROM OLD.address_erased_at)
  )
  EXECUTE FUNCTION refuse_change('invitations_address_kept', 'an invitation''s address is erased, and never changed');

-- A record of a change copies the row, and a copy would keep the address for good, so no change record of an
-- invitation names it, as none of an application key names its encrypted key.
DROP TRIGGER record_change ON invitations;

CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON invitations
  FOR EACH ROW EXECUTE FUNCTION record_change('email');

-- The runtime role writes an invitation with its categories, deletes both once claimed, and erases an address; it
-- changes no other column of an invitation but the two that record its withdrawal, granted before.
GRANT SELECT, INSERT, DELETE ON invitation_categories TO :"runtime_role";

GRANT INSERT, DELETE ON invitations TO :"runtime_role";

GRANT UPDATE (address_erased_at, email) ON invitations TO :"runtime_role";
