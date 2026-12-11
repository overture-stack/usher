-- A resource field's name is unique in any letter case, as a resource's external id is: once `Organization` is
-- defined, `organization` names it and no second field. The name keeps the letter case it was written in. The
-- collation is named so that letters beyond ASCII fold alike under any database default, the C locale's included.
-- The column's own uniqueness stays, which the lookups of a field by its exact name use.
--
-- A store holding two fields whose names differ only in letter case must have one of them renamed or removed
-- before this migration runs: it aborts at the index and changes nothing, both rows staying as they were.

CREATE UNIQUE INDEX resource_fields_name_unique ON resource_fields (lower(name COLLATE "und-x-icu"));
