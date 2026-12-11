import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { invitationView } from './invitationView.js';
import type { PeopleNaming } from './listedPeople.js';
import type { ViewedInvitation } from './types.js';

const BY_SUBJECT: PeopleNaming = {
	holder: (subject) => ({ hasAccount: true, subject }),
	principal: (subject) => ({ subject }),
};

const INVITED_AT = Date.UTC(2026, 11, 11, 15, 4, 5, 123);

const INVITATION: ViewedInvitation = {
	categories: ['global.controlled', 'resource.restricted'],
	email: 'ana@example.org',
	expiresAt: new Date(Date.UTC(2027, 0, 1)),
	id: '6b1f3c2e-8a4d-4f7b-9c1e-2d3a4b5c6d7e',
	invitedAt: new Date(INVITED_AT),
	inviterSubject: 'subject-ana',
	resource: 'STUDY-A1',
	role: 'viewer',
};

suite('an invitation as a listing shows it', () => {
	test('shows what it promises, who invited, when it was made and when it lapses, seven exact days later, and no token', () => {
		assert.deepEqual(invitationView(INVITATION, BY_SUBJECT), {
			address: 'ana@example.org',
			categories: ['global.controlled', 'resource.restricted'],
			expiresAt: '2027-01-01T00:00:00.000Z',
			id: INVITATION.id,
			invitedAt: '2026-12-11T15:04:05.123Z',
			invitedBy: { subject: 'subject-ana' },
			kind: 'invitation',
			lapsesAt: '2026-12-18T15:04:05.123Z',
			resource: 'STUDY-A1',
			role: 'viewer',
		});
	});

	test('shows the inviter as the listing names people, and no end for grants that never expire, nor a category for the whole resource', () => {
		const shown = invitationView(
			{ ...INVITATION, categories: [], expiresAt: null },
			{ ...BY_SUBJECT, principal: () => ({ name: 'Ana Example' }) },
		);

		assert.deepEqual(shown, {
			address: 'ana@example.org',
			categories: [],
			expiresAt: null,
			id: INVITATION.id,
			invitedAt: '2026-12-11T15:04:05.123Z',
			invitedBy: { name: 'Ana Example' },
			kind: 'invitation',
			lapsesAt: '2026-12-18T15:04:05.123Z',
			resource: 'STUDY-A1',
			role: 'viewer',
		});
		assert.equal(JSON.stringify(shown).includes('token'), false);
	});
});
