import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import type pg from 'pg';

import {
	BASE_FIXTURE,
	committedChange,
	committedInsert,
	committedQuery,
	INTEGRITY,
	isRestrictedDelete,
	openSeededDatabase,
	selectRows,
	unheldId,
	violation,
} from '../../testing/fixtures/database.js';
import { type PolicyFixture, POLICY_TABLES, qualified, seededId } from '../../testing/harness/policy.js';

const { resourceDetailValues, resourceDetails } = POLICY_TABLES;

const ORGANIZATION = 'Société Exemple du Nord';

const WITH_AN_ORGANIZATION: PolicyFixture = {
	...BASE_FIXTURE,
	details: { organization: { description: 'Who holds the data' } },
	resources: {
		...BASE_FIXTURE.resources,
		'STUDY-A1': {
			baseTier: 'grant',
			detailValues: { organization: ORGANIZATION },
			name: 'Cardiac Outcomes',
			offers: ['controlled', 'unmarked'],
		},
	},
};

const valuesOf = (client: pg.ClientBase, resourceId: string): Promise<readonly { value: string }[]> =>
	selectRows<{ value: string }>(
		client,
		`SELECT ${resourceDetailValues.columns.value} AS value FROM ${qualified(resourceDetailValues)} WHERE ${resourceDetailValues.columns.resourceId} = $1`,
		[resourceId],
	);

suite('resource details', () => {
	test("holds a resource's details only under the details the instance defines", async (context) => {
		const { owner, seeded } = await openSeededDatabase(context, WITH_AN_ORGANIZATION);
		const studyB2 = seededId(seeded.resources, 'STUDY-B2');

		await assert.rejects(
			committedInsert(owner, resourceDetailValues, {
				[resourceDetailValues.columns.detailId]: unheldId(),
				[resourceDetailValues.columns.resourceId]: studyB2,
				[resourceDetailValues.columns.value]: 'Institut Exemple du Sud',
			}),
			violation(INTEGRITY.foreignKey),
		);

		assert.deepEqual(await valuesOf(owner, studyB2), []);
	});

	test('defines each detail once across the instance', async (context) => {
		const { owner } = await openSeededDatabase(context, WITH_AN_ORGANIZATION);

		await assert.rejects(
			committedInsert(owner, resourceDetails, {
				[resourceDetails.columns.description]: 'The organization, again',
				[resourceDetails.columns.name]: 'organization',
			}),
			violation(INTEGRITY.unique),
		);

		assert.deepEqual(
			await selectRows(
				owner,
				`SELECT ${resourceDetails.columns.description} AS description FROM ${qualified(resourceDetails)} WHERE ${resourceDetails.columns.name} = 'organization'`,
			),
			[{ description: 'Who holds the data' }],
		);
	});

	test('keeps a detail definition while a resource holds a value for it', async (context) => {
		const { owner, seeded } = await openSeededDatabase(context, WITH_AN_ORGANIZATION);
		const organization = seededId(seeded.details, 'organization');

		await assert.rejects(
			committedQuery(
				owner,
				`DELETE FROM ${qualified(resourceDetails)} WHERE ${resourceDetails.columns.id} = $1`,
				[organization],
			),
			isRestrictedDelete,
		);

		assert.deepEqual(await valuesOf(owner, seededId(seeded.resources, 'STUDY-A1')), [{ value: ORGANIZATION }]);
	});

	test('holds one value per resource and detail', async (context) => {
		const { owner, seeded } = await openSeededDatabase(context, WITH_AN_ORGANIZATION);
		const studyA1 = seededId(seeded.resources, 'STUDY-A1');

		await assert.rejects(
			committedInsert(owner, resourceDetailValues, {
				[resourceDetailValues.columns.detailId]: seededId(seeded.details, 'organization'),
				[resourceDetailValues.columns.resourceId]: studyA1,
				[resourceDetailValues.columns.value]: 'Institut Exemple du Sud',
			}),
			violation(INTEGRITY.unique),
		);

		assert.deepEqual(await valuesOf(owner, studyA1), [{ value: ORGANIZATION }]);
	});

	test("records every change to a resource's details", async (context) => {
		const { owner, seeded } = await openSeededDatabase(context, WITH_AN_ORGANIZATION);
		const revised = 'Société Exemple du Nord-Est « Québec »';

		const { changeRecords: written } = await committedChange(owner, () =>
			owner.query(
				`UPDATE ${qualified(resourceDetailValues)} SET ${resourceDetailValues.columns.value} = $1 WHERE ${resourceDetailValues.columns.resourceId} = $2 AND ${resourceDetailValues.columns.detailId} = $3`,
				[revised, seededId(seeded.resources, 'STUDY-A1'), seededId(seeded.details, 'organization')],
			),
		);

		assert.deepEqual(
			written.map(({ newRow, oldRow, tableName }) => ({
				after: newRow?.[resourceDetailValues.columns.value],
				before: oldRow?.[resourceDetailValues.columns.value],
				tableName,
			})),
			[
				{
					after: revised,
					before: ORGANIZATION,
					tableName: resourceDetailValues.name,
				},
			],
		);
	});
});
