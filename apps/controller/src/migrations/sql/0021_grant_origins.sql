-- Each grant, and each decision on one, records how it came to be written: through the Management
-- API, or by a run of the EGO import, which records an imported submitter's acceptance on their
-- behalf. Every grant and decision written before this migration came through the Management API, so
-- each column takes that value for them and keeps no default after: each later insert names its
-- origin, and a writer naming none is refused.
ALTER TABLE grants ADD COLUMN origin text NOT NULL DEFAULT 'managementApi';

ALTER TABLE grants ALTER COLUMN origin DROP DEFAULT;

ALTER TABLE grants ADD CONSTRAINT grants_origin_known CHECK (origin IN ('egoImport', 'managementApi'));

ALTER TABLE grant_decisions ADD COLUMN origin text NOT NULL DEFAULT 'managementApi';

ALTER TABLE grant_decisions ALTER COLUMN origin DROP DEFAULT;

ALTER TABLE grant_decisions ADD CONSTRAINT grant_decisions_origin_known CHECK (origin IN ('egoImport', 'managementApi'));
