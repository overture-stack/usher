import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { committedContract, reasonEnumOf } from '../../testing/harness/contract.js';
import { RESOURCE_REVOCATION_REASONS } from './resourceLifecycleOperations.js';

suite("the reasons revoking a resource's access may give", () => {
	test('are exactly the reasons the contract lists for ResourceRevocation', async () => {
		assert.deepEqual(
			reasonEnumOf(await committedContract(), 'ResourceRevocation'),
			[...RESOURCE_REVOCATION_REASONS].toSorted(),
		);
	});
});
