-- An invitation may be withdrawn before it is claimed or lapses, as revoking a resource's access
-- withdraws its pending invitations. The row is kept, recording who withdrew it and when, so a
-- registration that ever held an invitation keeps that history. The Controller's role may set only
-- `withdrawn_at` and `withdrawn_by`.
ALTER TABLE invitations ADD COLUMN withdrawn_at timestamptz;

ALTER TABLE invitations ADD COLUMN withdrawn_by uuid REFERENCES users ON DELETE RESTRICT;

ALTER TABLE invitations ADD CONSTRAINT invitations_withdrawal_recorded
  CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL));

GRANT UPDATE (withdrawn_at, withdrawn_by) ON invitations TO :"runtime_role";
