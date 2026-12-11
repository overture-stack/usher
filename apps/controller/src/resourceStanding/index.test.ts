import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import * as resourceStanding from './index.js';

suite('the resource standing module', () => {
	test('exports at run time exactly the values its surface names', () => {
		assert.deepEqual(Object.keys(resourceStanding).toSorted(), [
			'INVITATION_LAPSE_DAYS',
			'PENDING_GRANT_LAPSE_DAYS',
			'STANDING_PROBLEMS',
			'countedOwnerCondition',
			'invitationLapseCutoff',
			'isLive',
			'lapsedGrantCondition',
			'latestDecisionOf',
			'liveGrantCondition',
			'maySee',
			'pendingGrantLapseCutoff',
			'pendingGrantLapsed',
			'readResourceStanding',
			'standingColumns',
		]);
	});
});
