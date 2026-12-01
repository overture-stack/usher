import { describe, expect, it } from 'vitest';

import { stepUpChallengeOf } from './stepUpChallenge.js';

const STEP_UP =
	'Bearer error="insufficient_user_authentication", error_description="A recent sign-in is needed", acr_values="urn:usher:confirmation", max_age=300';

describe('stepUpChallengeOf', () => {
	it('reads the level and the age a step-up challenge names', () => {
		expect(stepUpChallengeOf(STEP_UP)).toEqual({ acrValues: 'urn:usher:confirmation', maxAgeSeconds: 300 });
	});

	it('reads a challenge whose scheme and parameter names differ in letter case', () => {
		expect(
			stepUpChallengeOf('bearer ERROR="insufficient_user_authentication", ACR_VALUES="gold", MAX_AGE="0"'),
		).toEqual({ acrValues: 'gold', maxAgeSeconds: 0 });
	});

	it('keeps a comma or an equals sign inside a quoted value as part of the value', () => {
		expect(
			stepUpChallengeOf(
				'Bearer error_description="sign in, again = now", error="insufficient_user_authentication", acr_values="a b", max_age=60',
			),
		).toEqual({ acrValues: 'a b', maxAgeSeconds: 60 });
	});

	it('reads none from a Bearer challenge for another error, such as a refused token', () => {
		expect(stepUpChallengeOf('Bearer error="invalid_token", acr_values="gold", max_age=60')).toBeUndefined();
	});

	it('reads none from a challenge missing its level or its age', () => {
		expect(stepUpChallengeOf('Bearer error="insufficient_user_authentication", max_age=60')).toBeUndefined();
		expect(stepUpChallengeOf('Bearer error="insufficient_user_authentication", acr_values="gold"')).toBeUndefined();
	});

	it('reads none from an age that is not a whole number of seconds', () => {
		expect(
			stepUpChallengeOf('Bearer error="insufficient_user_authentication", acr_values="gold", max_age=-1'),
		).toBeUndefined();
		expect(
			stepUpChallengeOf('Bearer error="insufficient_user_authentication", acr_values="gold", max_age=1.5'),
		).toBeUndefined();
		expect(
			stepUpChallengeOf('Bearer error="insufficient_user_authentication", acr_values="gold", max_age=soon'),
		).toBeUndefined();
	});

	it('reads none from another scheme, an empty header or no header', () => {
		expect(
			stepUpChallengeOf('Basic error="insufficient_user_authentication", acr_values="gold", max_age=60'),
		).toBeUndefined();
		expect(stepUpChallengeOf('')).toBeUndefined();
		expect(stepUpChallengeOf(null)).toBeUndefined();
	});

	it('reads none from an unterminated quoted value', () => {
		expect(
			stepUpChallengeOf('Bearer error="insufficient_user_authentication, acr_values="gold", max_age=60'),
		).toBeUndefined();
	});
});
