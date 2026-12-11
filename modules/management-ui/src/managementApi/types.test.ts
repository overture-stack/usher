// @vitest-environment node

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
	ACCESS_LEVELS,
	CAPABILITY_FIELDS,
	CATEGORY_FIELDS,
	CATEGORY_LIST_FIELDS,
	DECISION_FIELDS,
	DECISIONS,
	GRANT_BY_ADDRESS_FIELDS,
	GRANT_CREATION_FIELDS,
	GRANT_FIELDS,
	GRANT_LIST_FIELDS,
	GRANT_PAGE_FIELDS,
	GRANT_REQUEST_FIELDS,
	GRANT_REQUEST_LIST_FIELDS,
	GRANT_REQUEST_STATES,
	GRANT_REVOCATION_FIELDS,
	GRANT_REVOCATION_REASONS,
	GRANT_STATES,
	HOLDER_FIELDS,
	HOLDER_VIEW_FIELDS,
	PRINCIPAL_BY_SUBJECT_FIELDS,
	PROBLEM_DETAILS_FIELDS,
	RESOURCE_FIELDS,
	RESOURCE_PAGE_FIELDS,
	SERVING_REPORT_FIELDS,
} from './types.js';

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const memberOf = (value: unknown, name: string): unknown => (isRecord(value) ? value[name] : undefined);

const contract: unknown = JSON.parse(
	readFileSync(new URL('../../../../apps/controller/openapi.json', import.meta.url), 'utf8'),
);

const schemaOf = (schemaName: string): unknown =>
	memberOf(memberOf(memberOf(contract, 'components'), 'schemas'), schemaName);

// A schema's field names, split as a manifest splits them, each sorted.
const schemaFields = (schema: unknown): { optional: readonly string[]; required: readonly string[] } => {
	const properties = memberOf(schema, 'properties');
	const listed = memberOf(schema, 'required');
	const required = Array.isArray(listed) ? listed.map(String) : [];
	const names = isRecord(properties) ? Object.keys(properties) : [];
	return {
		optional: names.filter((name) => !required.includes(name)).toSorted(),
		required: [...required].toSorted(),
	};
};

// A manifest's field names, whatever type it lists them for.
interface ListedFields {
	optional: readonly PropertyKey[];
	required: readonly PropertyKey[];
}

const sortedFields = (manifest: ListedFields): { optional: readonly string[]; required: readonly string[] } => ({
	optional: manifest.optional.map(String).toSorted(),
	required: manifest.required.map(String).toSorted(),
});

// Each manifest, by the schema it mirrors.
const MIRRORED: Readonly<Record<string, ListedFields>> = {
	Capability: CAPABILITY_FIELDS,
	Category: CATEGORY_FIELDS,
	CategoryList: CATEGORY_LIST_FIELDS,
	Decision: DECISION_FIELDS,
	Grant: GRANT_FIELDS,
	GrantByAddress: GRANT_BY_ADDRESS_FIELDS,
	GrantCreation: GRANT_CREATION_FIELDS,
	GrantList: GRANT_LIST_FIELDS,
	GrantPage: GRANT_PAGE_FIELDS,
	GrantRequest: GRANT_REQUEST_FIELDS,
	GrantRequestList: GRANT_REQUEST_LIST_FIELDS,
	GrantRevocation: GRANT_REVOCATION_FIELDS,
	Holder: HOLDER_FIELDS,
	HolderView: HOLDER_VIEW_FIELDS,
	PrincipalBySubject: PRINCIPAL_BY_SUBJECT_FIELDS,
	ProblemDetails: PROBLEM_DETAILS_FIELDS,
	Resource: RESOURCE_FIELDS,
	ResourcePage: RESOURCE_PAGE_FIELDS,
	ServingReport: SERVING_REPORT_FIELDS,
};

describe("the package's types for the Management API", () => {
	it.each(Object.entries(MIRRORED))(
		'list exactly the fields %s holds, each required where the contract requires it',
		(schemaName, manifest) => {
			expect(sortedFields(manifest)).toEqual(schemaFields(schemaOf(schemaName)));
		},
	);

	it("list exactly the contract's grant states", () => {
		expect([...GRANT_STATES]).toEqual(memberOf(schemaOf('GrantState'), 'enum'));
	});

	it("list exactly the contract's decisions", () => {
		expect([...DECISIONS]).toEqual(
			memberOf(memberOf(memberOf(schemaOf('Decision'), 'properties'), 'decision'), 'enum'),
		);
	});

	it("list exactly the contract's access levels", () => {
		expect([...ACCESS_LEVELS]).toEqual(memberOf(schemaOf('AccessLevel'), 'enum'));
	});

	it("list exactly the contract's grant request states", () => {
		expect([...GRANT_REQUEST_STATES]).toEqual(memberOf(schemaOf('GrantRequestState'), 'enum'));
	});

	it("list exactly the contract's grant revocation reasons", () => {
		expect([...GRANT_REVOCATION_REASONS]).toEqual(
			memberOf(memberOf(memberOf(schemaOf('GrantRevocation'), 'properties'), 'reason'), 'enum'),
		);
	});

	it('mirror only schemas the contract holds', () => {
		expect(Object.keys(MIRRORED).filter((schemaName) => schemaOf(schemaName) === undefined)).toEqual([]);
	});
});
