-- The values an instance defines for its resources, such as the organization running a study, are named for what
-- they are: a resource's details, beside the display name and the description every resource has. "Resource field"
-- keeps its other meaning, the catalogue field naming a record's resource, which a Bridge reads. The tables, the
-- column holding a definition's id, and every constraint and index carrying the old names are renamed, so the store
-- speaks of details alone. Their rows, grants, triggers and positions are kept: a rename carries them, and the
-- policy store's triggers, which name no table in their bodies, keep recording and raising as they did. The change
-- records already written keep the table and column names they were written under, as a record of a change is not
-- rewritten.
ALTER TABLE resource_fields RENAME TO resource_details;
ALTER TABLE resource_field_values RENAME TO resource_detail_values;
ALTER TABLE resource_detail_values RENAME COLUMN field_id TO detail_id;

ALTER TABLE resource_details RENAME CONSTRAINT resource_fields_pkey TO resource_details_pkey;
ALTER TABLE resource_details RENAME CONSTRAINT resource_fields_name_key TO resource_details_name_key;
ALTER TABLE resource_details RENAME CONSTRAINT resource_fields_name_check TO resource_details_name_check;
ALTER INDEX resource_fields_name_unique RENAME TO resource_details_name_unique;

ALTER TABLE resource_detail_values RENAME CONSTRAINT resource_field_values_pkey TO resource_detail_values_pkey;
ALTER TABLE resource_detail_values RENAME CONSTRAINT resource_field_values_resource_id_fkey TO resource_detail_values_resource_id_fkey;
ALTER TABLE resource_detail_values RENAME CONSTRAINT resource_field_values_field_id_fkey TO resource_detail_values_detail_id_fkey;
ALTER INDEX resource_field_values_field_id RENAME TO resource_detail_values_detail_id;
