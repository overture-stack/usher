import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { committedContract, reasonEnumOf } from '../../testing/harness/contract.js';
import { GIVEN_REVOCATION_REASONS } from './revocationReasons.js';

suite("the reasons a grant's revocation may give", () => {
	test('are exactly the reasons the contract lists for GrantRevocation', async () => {
		assert.deepEqual(
			reasonEnumOf(await committedContract(), 'GrantRevocation'),
			[...GIVEN_REVOCATION_REASONS].toSorted(),
		);
	});
});
