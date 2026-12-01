import type { StepUpChallenge } from './hostInterface.js';

const STEP_UP_ERROR = 'insufficient_user_authentication';

// One auth-param of RFC 9110: a token name, `=`, then a token or a quoted string, then a comma or the end.
const AUTH_PARAM = /\s*([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+))\s*(?:,|$)/y;

const WHOLE_SECONDS = /^\d+$/;

// A challenge's parameters by lowercase name, or undefined when any part fails to parse.
const parametersOf = (
	text: string,
	from: number,
	found: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | undefined => {
	if (from >= text.length) {
		return found;
	}
	AUTH_PARAM.lastIndex = from;
	const match = AUTH_PARAM.exec(text);
	if (match?.[1] !== undefined) {
		const value = match[2]?.replaceAll(/\\(.)/g, '$1') ?? match[3] ?? '';
		return parametersOf(text, AUTH_PARAM.lastIndex, { ...found, [match[1].toLowerCase()]: value });
	}
	return undefined;
};

/**
 * The step-up a `WWW-Authenticate` header asks for (RFC 9470): a `Bearer` challenge whose `error` is
 * `insufficient_user_authentication`, naming `acr_values` and a whole number of seconds as `max_age`.
 * Anything else, a refused token's challenge included, is no step-up.
 *
 * @param header the header's value, `null` when the answer carried none.
 */
export const stepUpChallengeOf = (header: string | null): StepUpChallenge | undefined => {
	const scheme = /^\s*bearer\s+/i.exec(header ?? '');
	const parameters = scheme === null ? undefined : parametersOf(header ?? '', scheme[0].length, {});
	const acrValues = parameters?.['acr_values'];
	const maxAge = parameters?.['max_age'];
	if (
		parameters?.['error'] === STEP_UP_ERROR &&
		acrValues !== undefined &&
		acrValues !== '' &&
		maxAge !== undefined &&
		WHOLE_SECONDS.test(maxAge)
	) {
		return { acrValues, maxAgeSeconds: Number(maxAge) };
	}
	return undefined;
};
