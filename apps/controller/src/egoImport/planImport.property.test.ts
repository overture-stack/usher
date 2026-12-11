import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import fastCheck from 'fast-check';

import { planImport } from './planImport.js';
import type { AddressAnswer, EgoUser, ImportInput, SubjectAnswer } from './types.js';

const SUBJECTS = ['google-1', 'subject-1', 'subject-2', 'subject-3', 'subject-administrator'];
const ADDRESSES = ['one@example.org', 'Two@Example.org', 'three@example.org'];

const SUBJECT_ANSWER: fastCheck.Arbitrary<SubjectAnswer> = fastCheck.oneof(
	fastCheck.constant({ kind: 'absent' as const }),
	fastCheck.record({
		email: fastCheck.option(fastCheck.constantFrom(...ADDRESSES), { nil: null }),
		kind: fastCheck.constant('held' as const),
	}),
);

const ADDRESS_ANSWER: fastCheck.Arbitrary<AddressAnswer> = fastCheck.oneof(
	fastCheck.constant({ kind: 'none' as const }),
	fastCheck.constant({ kind: 'several' as const }),
	fastCheck.record({ kind: fastCheck.constant('resolved' as const), subject: fastCheck.constantFrom(...SUBJECTS) }),
);

// A user drawn across every way of being sought: a Keycloak subject, an address in place of one, or
// another provider; any EGO status; with or without an address.
const USER = (index: number): fastCheck.Arbitrary<EgoUser> =>
	fastCheck.record({
		email: fastCheck.option(fastCheck.constantFrom(...ADDRESSES), { nil: null }),
		id: fastCheck.constant(`ego-${index}`),
		providerSubjectId: fastCheck.constantFrom(...SUBJECTS, ...ADDRESSES),
		providerType: fastCheck.constantFrom('KEYCLOAK' as const, 'GOOGLE' as const),
		status: fastCheck.constantFrom('APPROVED' as const, 'APPROVED' as const, 'DISABLED' as const),
	});

const INPUT: fastCheck.Arbitrary<ImportInput> = fastCheck
	.record({
		addresses: fastCheck.tuple(...ADDRESSES.map(() => ADDRESS_ANSWER)),
		existing: fastCheck.boolean(),
		subjects: fastCheck.tuple(...SUBJECTS.map(() => SUBJECT_ANSWER)),
		users: fastCheck
			.integer({ max: 6, min: 1 })
			.chain((count) => fastCheck.tuple(...Array.from({ length: count }, (_, index) => USER(index)))),
	})
	.map(({ addresses, existing, subjects, users }) => ({
		administratorSubject: 'subject-administrator',
		configuration: { accessLevel: 'grant', allStudyPolicies: [], policyPrefixes: ['WW-'] },
		directory: {
			addresses: new Map(
				ADDRESSES.map((address, index) => [address.toLowerCase(), addresses[index] ?? { kind: 'none' }]),
			),
			subjects: new Map(SUBJECTS.map((subject, index) => [subject, subjects[index] ?? { kind: 'absent' }])),
		},
		export: {
			formatVersion: 1,
			groups: [{ description: null, id: 'group-a1', members: users.map(({ id }) => id), name: 'a1' }],
			policies: [
				{
					groupPermissions: [{ accessLevel: 'WRITE', groupId: 'group-a1' }],
					id: 'policy-a1',
					name: 'WW-A1',
					userPermissions: [],
				},
			],
			studiesHoldingData: [],
			users,
		},
		store: {
			definedDetailNames: [],
			externalIdMaximumLength: 128,
			resources: existing ? [{ externalId: 'A1', retired: false }] : [],
			submitterGrants: [],
		},
	}));

const ADDRESS_RESOLUTIONS: ReadonlySet<string> = new Set([
	'address',
	'addressAfterUnknownSubject',
	'legacySubjectAsAddress',
]);

suite('planning an EGO import, over generated exports and directory answers', () => {
	test('writes a grant through an address only when the directory resolved that address to that one account, and through a subject only when it holds that subject and the address names no other account', () => {
		fastCheck.assert(
			fastCheck.property(INPUT, (input) => {
				const { report, writes } = planImport(input);
				const members = report.studies.flatMap(({ members: listed }) => listed);
				const usersById = new Map(input.export.users.map((user) => [user.id, user]));

				writes.grants.forEach(({ subject }) => {
					assert.notEqual(subject, input.administratorSubject);
					const granted = members.filter((member) => member.reason === null && member.subject === subject);
					assert.equal(granted.length >= 1, true, `a member written ${subject} is listed with no reason`);
				});
				members
					.filter(({ reason }) => reason === null)
					.forEach((member) => {
						const user = usersById.get(member.egoId);
						assert.ok(user);
						assert.equal(user.status, 'APPROVED');
						if (member.resolution !== null && ADDRESS_RESOLUTIONS.has(member.resolution)) {
							const address =
								member.resolution === 'legacySubjectAsAddress' ? user.providerSubjectId : user.email;
							const answer = input.directory.addresses.get(address?.toLowerCase() ?? '');
							assert.equal(answer?.kind, 'resolved');
							assert.equal(answer?.kind === 'resolved' ? answer.subject : undefined, member.subject);
						} else {
							assert.equal(member.resolution, 'subject');
							assert.equal(member.subject, user.providerSubjectId);
							assert.equal(input.directory.subjects.get(user.providerSubjectId)?.kind, 'held');
							const byAddress =
								user.email === null
									? undefined
									: input.directory.addresses.get(user.email.toLowerCase());
							assert.equal(byAddress?.kind === 'resolved' && byAddress.subject !== member.subject, false);
						}
					});
				assert.deepEqual(
					[...new Set(writes.grants.map(({ subject }) => subject))].toSorted(),
					writes.grants.map(({ subject }) => subject).toSorted(),
				);
			}),
			{ numRuns: 2000 },
		);
	});

	test('writes grants through every kind of resolution among the inputs generated, so the property above is never vacuous', () => {
		const written = new Set(
			fastCheck
				.sample(INPUT, { numRuns: 2000, seed: 216 })
				.flatMap((input) => planImport(input).report.studies.flatMap(({ members }) => members))
				.filter(({ reason }) => reason === null)
				.map(({ resolution }) => resolution),
		);

		assert.deepEqual([...written].toSorted(), [
			'address',
			'addressAfterUnknownSubject',
			'legacySubjectAsAddress',
			'subject',
		]);
	});
});
