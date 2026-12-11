-- Widening requests: a person asks to widen who reaches a resource, by its base tier, its curators' reach to
-- its staged records, or both. Widening shows a resource's records to more people, so the ask waits for someone
-- else to confirm it. A request is open until it is confirmed, declined, withdrawn, superseded by a newer ask, or
-- closed by the Controller as lapsed or as its asker losing standing, and a closed request is kept as recorded.

-- A request asks for one or both widenings, each held as a pair of values, before and after. While open it has no
-- outcome; closing it records the outcome and its instant, and names the person closing it unless the Controller
-- closed it. A resource holds at most one open request, and deleting the resource deletes its requests.
CREATE TABLE widening_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES resources ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL,
  base_tier_before text,
  base_tier_after text,
  curators_reach_staged_records_before boolean,
  curators_reach_staged_records_after boolean,
  outcome text,
  closed_at timestamptz,
  closed_by uuid REFERENCES users ON DELETE RESTRICT,
  CONSTRAINT widening_requests_base_tier_pair
    CHECK (num_nonnulls(base_tier_before, base_tier_after) IN (0, 2)),
  CONSTRAINT widening_requests_base_tier_widens
    CHECK (base_tier_before IS NULL OR (base_tier_before, base_tier_after) IN (
      ('grant', 'registered'), ('grant', 'open'), ('registered', 'open')
    )),
  CONSTRAINT widening_requests_curators_pair
    CHECK (num_nonnulls(curators_reach_staged_records_before, curators_reach_staged_records_after) IN (0, 2)),
  CONSTRAINT widening_requests_curators_widens
    CHECK (curators_reach_staged_records_before IS NULL
      OR (NOT curators_reach_staged_records_before AND curators_reach_staged_records_after)),
  CONSTRAINT widening_requests_changes_something
    CHECK (base_tier_before IS NOT NULL OR curators_reach_staged_records_before IS NOT NULL),
  CONSTRAINT widening_requests_outcome_known
    CHECK (outcome IN ('confirmed', 'declined', 'withdrawn', 'superseded', 'lapsed', 'askerLostStanding')),
  CONSTRAINT widening_requests_closed_pair
    CHECK (num_nonnulls(outcome, closed_at) IN (0, 2)),
  CONSTRAINT widening_requests_closed_after_requested
    CHECK (closed_at IS NULL OR closed_at >= requested_at),
  CONSTRAINT widening_requests_closed_by_when_closed
    CHECK ((closed_by IS NOT NULL) = COALESCE(outcome IN ('confirmed', 'declined', 'superseded', 'withdrawn'), false)),
  CONSTRAINT widening_requests_closed_by_another
    CHECK (
      CASE
        WHEN outcome IN ('confirmed', 'declined') THEN closed_by IS DISTINCT FROM requested_by
        WHEN outcome = 'withdrawn' THEN closed_by IS NOT DISTINCT FROM requested_by
        ELSE true
      END
    )
);

CREATE UNIQUE INDEX widening_requests_one_open_per_resource ON widening_requests (resource_id)
  WHERE outcome IS NULL;

CREATE INDEX widening_requests_requested_by ON widening_requests (requested_by);

-- A request's outcome is kept as recorded: once set, neither it nor its closing instant or closer changes. Nothing
-- keeps a request from deletion, since deleting its resource deletes it, and the audit trail keeps its events.
CREATE TRIGGER keep_outcome BEFORE UPDATE ON widening_requests
  FOR EACH ROW WHEN (
    OLD.outcome IS NOT NULL
    AND (
      NEW.outcome IS DISTINCT FROM OLD.outcome
      OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
      OR NEW.closed_by IS DISTINCT FROM OLD.closed_by
    )
  )
  EXECUTE FUNCTION refuse_change(
    'widening_requests_outcome_kept', 'a widening request''s outcome is kept as recorded'
  );

CREATE TRIGGER record_change AFTER INSERT OR UPDATE OR DELETE ON widening_requests
  FOR EACH ROW EXECUTE FUNCTION record_change();

-- The runtime role asks, closes and withdraws a request, and deletes one with its resource; it changes nothing else of
-- a request.
GRANT SELECT, INSERT, DELETE ON widening_requests TO :"runtime_role";
GRANT UPDATE (outcome, closed_at, closed_by) ON widening_requests TO :"runtime_role";
