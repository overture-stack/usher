import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { readImportConfiguration } from './readImportConfiguration.js';

const OBJECT_RULE = 'is not an object holding accessLevel, allStudyPolicies and policyPrefixes alone';

const CONFIGURED = { accessLevel: 'grant', allStudyPolicies: ['WW-ALL'], policyPrefixes: ['WW-', 'SONG-'] };

const refusedRuleOf = (value: unknown): string => {
	const reading = readImportConfiguration(value);
	assert.equal(reading.kind, 'refused', `${JSON.stringify(value)} is refused`);
	return reading.kind === 'refused' ? reading.rule : '';
};

const withMember = (name: string, value: unknown): Record<string, unknown> => ({ ...CONFIGURED, [name]: value });

suite("reading an EGO import run's configuration", () => {
	test('reads an object holding an access level, the all-study policies and the policy prefixes, in any order', () => {
		assert.deepEqual(
			readImportConfiguration(
				JSON.parse('{"policyPrefixes":["WW-","SONG-"],"accessLevel":"grant","allStudyPolicies":["WW-ALL"]}'),
			),
			{ kind: 'read', value: CONFIGURED },
		);
	});

	test('reads each base tier as an access level', () => {
		['open', 'registered', 'grant'].forEach((accessLevel) => {
			assert.deepEqual(readImportConfiguration(withMember('accessLevel', accessLevel)), {
				kind: 'read',
				value: { ...CONFIGURED, accessLevel },
			});
		});
	});

	test('reads an empty list of all-study policies, since an instance may have none', () => {
		assert.deepEqual(readImportConfiguration(withMember('allStudyPolicies', [])), {
			kind: 'read',
			value: { ...CONFIGURED, allStudyPolicies: [] },
		});
	});

	test('reads prefixes where one begins another, and policy names differing only in letter case', () => {
		assert.deepEqual(readImportConfiguration(withMember('policyPrefixes', ['WW-', 'WW-STUDY-'])), {
			kind: 'read',
			value: { ...CONFIGURED, policyPrefixes: ['WW-', 'WW-STUDY-'] },
		});
		assert.deepEqual(readImportConfiguration(withMember('allStudyPolicies', ['WW-ALL', 'ww-all'])), {
			kind: 'read',
			value: { ...CONFIGURED, allStudyPolicies: ['WW-ALL', 'ww-all'] },
		});
	});

	test('refuses anything but an object holding accessLevel, allStudyPolicies and policyPrefixes alone', () => {
		[
			null,
			'WW-',
			['WW-'],
			true,
			0,
			{},
			{ accessLevel: 'grant', policyPrefixes: ['WW-'] },
			{ ...CONFIGURED, audiences: ['arranger'] },
			JSON.parse('{"accessLevel":"grant","allStudyPolicies":[],"policyPrefixes":["WW-"],"__proto__":{}}'),
		].forEach((value) => {
			assert.equal(refusedRuleOf(value), OBJECT_RULE, JSON.stringify(value));
		});
	});

	test('refuses an access level that is not a base tier', () => {
		['', 'Open', 'public', 'controlled', null, 1].forEach((accessLevel) => {
			assert.equal(
				refusedRuleOf(withMember('accessLevel', accessLevel)),
				'has an accessLevel that is not open, registered or grant',
				JSON.stringify(accessLevel),
			);
		});
	});

	test('refuses policy prefixes that are not a list of at least one string', () => {
		[[], 'WW-', null, ['WW-', 3], [null], { 0: 'WW-' }].forEach((policyPrefixes) => {
			assert.equal(
				refusedRuleOf(withMember('policyPrefixes', policyPrefixes)),
				'has a policyPrefixes that is not a list of at least one string',
				JSON.stringify(policyPrefixes),
			);
		});
	});

	test('refuses an empty policy prefix', () => {
		assert.equal(
			refusedRuleOf(withMember('policyPrefixes', ['WW-', ''])),
			'has a policyPrefixes holding an empty prefix',
		);
	});

	test('refuses a policy prefix repeating another, ignoring letter case', () => {
		[
			['WW-', 'WW-'],
			['WW-', 'ww-'],
			['SONG-', 'WW-', 'Song-'],
		].forEach((policyPrefixes) => {
			assert.equal(
				refusedRuleOf(withMember('policyPrefixes', policyPrefixes)),
				'has a policyPrefixes holding a prefix that repeats another, ignoring letter case',
				JSON.stringify(policyPrefixes),
			);
		});
	});

	test('refuses all-study policies that are not a list of strings', () => {
		['WW-ALL', null, [1], ['WW-ALL', false], { 0: 'WW-ALL' }].forEach((allStudyPolicies) => {
			assert.equal(
				refusedRuleOf(withMember('allStudyPolicies', allStudyPolicies)),
				'has an allStudyPolicies that is not a list of strings',
				JSON.stringify(allStudyPolicies),
			);
		});
	});

	test('refuses an empty all-study policy name', () => {
		assert.equal(
			refusedRuleOf(withMember('allStudyPolicies', ['WW-ALL', ''])),
			'has an allStudyPolicies holding an empty policy name',
		);
	});

	test('refuses an all-study policy name repeating another exactly', () => {
		assert.equal(
			refusedRuleOf(withMember('allStudyPolicies', ['WW-ALL', 'SONG-ALL', 'WW-ALL'])),
			'has an allStudyPolicies holding a policy name that repeats another',
		);
	});

	test('names no value it refuses', () => {
		const secretLooking = 'PREFIX-THAT-MUST-NOT-ECHO-';
		[
			withMember('accessLevel', secretLooking),
			withMember('policyPrefixes', [secretLooking, secretLooking.toLowerCase()]),
			withMember('allStudyPolicies', [secretLooking, secretLooking]),
		].forEach((value) => {
			assert.equal(refusedRuleOf(value).includes(secretLooking), false, JSON.stringify(value));
			assert.equal(refusedRuleOf(value).toLowerCase().includes(secretLooking.toLowerCase()), false);
		});
	});
});
