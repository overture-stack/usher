import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { committedContract, reasonEnumOf } from '../../testing/harness/contract.js';
import { PRINCIPAL_REVOCATION_REASONS, SIGN_OUT_EVERYONE_REASONS } from './reasons.js';

suite("the reasons a principal's revocation may give", () => {
	test('are exactly the reasons the contract lists for PrincipalRevocation', async () => {
		assert.deepEqual(
			reasonEnumOf(await committedContract(), 'PrincipalRevocation'),
			[...PRINCIPAL_REVOCATION_REASONS].toSorted(),
		);
	});
});

suite('the reasons a sign-out of everyone may give', () => {
	test('are exactly the reasons the contract lists for SignOutEveryone', async () => {
		assert.deepEqual(
			reasonEnumOf(await committedContract(), 'SignOutEveryone'),
			[...SIGN_OUT_EVERYONE_REASONS].toSorted(),
		);
	});
});
