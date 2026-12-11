-- An application is an actor of its own kind, beside a person, a service account, the system and an anonymous
-- visitor: an application serving a resource reports that it cannot serve it, and the report is its act, which no
-- person or service account performed and the system did not notice on its own. Its id, the application's id as
-- the registration gave it, is the actor's id wherever one is named.
--
-- The change record's actor kinds gain `application`. Its actor id is held in the column that holds a person's or a
-- service account's subject, `idp_subject_id`, which keeps its name since every actor is named in it; for an
-- application it holds the application's id. As for a person and a service account, an application is named, so the
-- id is required, and the kinds naming nobody still name none. The trigger recording a change reads the kind from
-- the transaction's declaration and checks nothing of it, so it needs no change.
ALTER TABLE change_records DROP CONSTRAINT change_records_actor_type_check;

ALTER TABLE change_records ADD CONSTRAINT change_records_actor_type_check
  CHECK (actor_type IN ('anonymous', 'application', 'human', 'serviceAccount', 'system'));

ALTER TABLE change_records DROP CONSTRAINT change_records_actor_named;

ALTER TABLE change_records ADD CONSTRAINT change_records_actor_named CHECK (
  (actor_type IN ('application', 'human', 'serviceAccount')) = (idp_subject_id IS NOT NULL AND idp_subject_id <> '')
);
