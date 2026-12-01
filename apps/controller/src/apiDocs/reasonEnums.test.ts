import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { committedContract, reasonEnumOf, reasonOf, requestSchemaNames } from '../../testing/harness/contract.js';

suite('the reasons the contract names', () => {
	test('gives every request schema holding a reason an enum of distinct reasons, sorted', async () => {
		const contract = await committedContract();

		const enums = requestSchemaNames(contract)
			.filter((schemaName) => reasonOf(contract, schemaName) !== undefined)
			.map((schemaName) => ({ listed: reasonEnumOf(contract, schemaName), schemaName }));

		assert.deepEqual(
			enums.map(({ schemaName }) => schemaName),
			[
				'ApplicationKeyRevocation',
				'GrantRevocation',
				'PrincipalRevocation',
				'ResourceRevocation',
				'RestorationRequest',
				'SignOutEveryone',
				'SuppressionRequest',
			],
		);
		enums.forEach(({ listed, schemaName }) => {
			assert.ok(listed.length > 0, `${schemaName}.reason has an enum`);
			assert.deepEqual(
				listed,
				[...new Set(listed)].toSorted(),
				`${schemaName}.reason's enum is distinct and sorted`,
			);
		});
	});
});
