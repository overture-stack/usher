import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { committedContract, reasonEnumOf } from '../../testing/harness/contract.js';
import { KEY_REVOCATION_REASONS } from './createApplicationRoutes.js';

suite("the reasons an application key's revocation may give", () => {
	test('are exactly the reasons the contract lists for ApplicationKeyRevocation', async () => {
		assert.deepEqual(
			reasonEnumOf(await committedContract(), 'ApplicationKeyRevocation'),
			[...KEY_REVOCATION_REASONS].toSorted(),
		);
	});
});
