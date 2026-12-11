-- An application serving a resource reports when it cannot serve it, and clears the report once it can, so a
-- resource a data service failed to take is seen by its owners and the platform administrators rather than
-- sitting here with grants while its submitters' uploads fail unexplained. An application holds at most one
-- report on a resource, which a new report replaces. A report holds a code the application chooses, a camelCase
-- identifier, and optionally a detail in plain text; never a record's data.
--
-- The rules the Controller applies before a write are held here where SQL can hold them: the code's form and
-- length, and the detail's length in characters and its freedom from control characters. The detail's
-- normalization form is the Controller's alone to judge, since the server's encoding is not fixed.
--
-- The table is operational, like used_channel_assertions: no trigger records its changes, since a record of a change
-- copies the row, and a copy would keep every detail permanently. Each change is recorded by its
-- resource.servingReport event, without the detail.
--
-- A report is removed with its application's place in the resource's served set, by the same operation, and with
-- the registration it belongs to. A retirement takes the resource out of every application's served set and
-- keeps its reports, so a retired resource shows what its applications reported until it was retired.
CREATE TABLE serving_reports (
  application_id uuid NOT NULL REFERENCES applications ON DELETE RESTRICT,
  resource_id uuid NOT NULL REFERENCES resources ON DELETE RESTRICT,
  code text NOT NULL,
  detail text,
  reported_at timestamptz NOT NULL,
  PRIMARY KEY (application_id, resource_id),
  CONSTRAINT serving_reports_code_form CHECK (code ~ '^[a-z][A-Za-z0-9]{0,63}$'),
  CONSTRAINT serving_reports_detail_length CHECK (detail IS NULL OR char_length(detail) <= 256),
  CONSTRAINT serving_reports_detail_plain CHECK (detail IS NULL OR detail !~ '[\x01-\x1f\x7f-\x9f]')
);

CREATE INDEX serving_reports_resource_id ON serving_reports (resource_id);

-- The runtime role sets, replaces and clears a report, and changes nothing else of one.
GRANT SELECT, INSERT, DELETE ON serving_reports TO :"runtime_role";
GRANT UPDATE (code, detail, reported_at) ON serving_reports TO :"runtime_role";
