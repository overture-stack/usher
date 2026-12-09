import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { answer, fakeHost, type FakeHost, type FakeRoute } from '../../testing/peripherals/fakeHost.js';
import type { Grant, GrantState, Resource } from '../managementApi/types.js';
import { ManagementUiProvider, type RoleOption } from '../ManagementUiProvider.js';
import { ResourceGrantsScreen } from './ResourceGrantsScreen.js';

const RESOURCE: Resource = {
	accessLevel: 'grant',
	applications: [],
	categories: [],
	curatorsReachStagedRecords: false,
	description: null,
	details: {},
	displayName: 'Coastal sampling',
	externalId: 'STUDY-A1',
	registeredAt: '2026-11-01T00:00:00Z',
	retired: false,
	suppressed: false,
	updatedAt: '2026-11-01T00:00:00Z',
};

const grant = (id: string, email: string, role: string, state: GrantState, category: string | null = null): Grant => ({
	category,
	expiresAt: null,
	grantedAt: '2026-11-02T00:00:00Z',
	grantedBy: { subject: 'granter' },
	holder: { email, hasAccount: true, subject: `subject-${id}` },
	id,
	kind: 'grant',
	resource: 'STUDY-A1',
	revokedAt: null,
	role,
	selfGrant: false,
	state,
});

const ROLES: readonly RoleOption[] = [
	{ label: 'Owner', name: 'owner', takesCategories: false },
	{ label: 'Viewer', name: 'viewer', takesCategories: true },
];

const VOCABULARY = { resource: { indefinite: 'a study', plural: 'studies', singular: 'study' } };

const SCREEN = 'grants:STUDY-A1';

const REQUEST_SENT = 'Sent. Access begins once it is accepted.';

// Routes for a study holding the given grants, with any further routes beside them.
const studyRoutes = (
	grants: readonly Grant[],
	routes: Readonly<Record<string, FakeRoute>> = {},
): Readonly<Record<string, FakeRoute>> => ({
	'GET /admin/categories': () =>
		answer(200, {
			categories: [
				{ description: null, name: 'global.controlled' },
				{ description: null, name: 'global.unmarked' },
			],
		}),
	'GET /admin/resources/STUDY-A1': () => answer(200, RESOURCE),
	'GET /admin/resources/STUDY-A1/grants': () => answer(200, { grants }),
	...routes,
});

const renderScreen = (host: FakeHost): void => {
	render(
		<ManagementUiProvider
			host={host}
			roles={ROLES}
			vocabulary={VOCABULARY}
		>
			<ResourceGrantsScreen
				externalId="STUDY-A1"
				resourcesHref="/manage"
			/>
		</ManagementUiProvider>,
	);
};

afterEach(() => {
	cleanup();
	sessionStorage.clear();
	vi.restoreAllMocks();
});

describe('ResourceGrantsScreen', () => {
	it("titles the screen with the resource's name and links back to the host's list", async () => {
		renderScreen(fakeHost(studyRoutes([])));

		expect(await screen.findByRole('heading', { name: 'Coastal sampling' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'All studies' }).getAttribute('href')).toBe('/manage');
	});

	it("shows each grant's person by email, its role by the host's label, its category and its state", async () => {
		renderScreen(
			fakeHost(studyRoutes([grant('grant-1', 'ana@example.org', 'viewer', 'pending', 'global.controlled')])),
		);

		const row = await screen.findByRole('row', { name: /ana@example\.org/ });
		expect(row.textContent).toContain('Viewer');
		expect(row.textContent).toContain('global.controlled');
		expect(row.textContent).toContain('Awaiting a reply');
	});

	it('shows a lapsed grant as not answered in time, and offers its removal', async () => {
		renderScreen(
			fakeHost(studyRoutes([grant('grant-5', 'ed@example.org', 'viewer', 'lapsed', 'global.controlled')])),
		);

		const row = await screen.findByRole('row', { name: /ed@example\.org/ });
		expect(row.textContent).toContain('No reply in time');
		expect(within(row).queryByRole('button', { name: 'Remove access' })).not.toBeNull();
	});

	it('says no one has access yet when the resource holds no grants', async () => {
		renderScreen(fakeHost(studyRoutes([])));

		expect(await screen.findByText('No people have access to this study yet.')).toBeTruthy();
	});

	it('offers to remove every grant not yet revoked', async () => {
		renderScreen(
			fakeHost(
				studyRoutes([
					grant('grant-1', 'ana@example.org', 'viewer', 'accepted', 'global.controlled'),
					grant('grant-2', 'bo@example.org', 'viewer', 'pending', 'global.controlled'),
					grant('grant-3', 'cy@example.org', 'viewer', 'declined', 'global.controlled'),
					grant('grant-4', 'di@example.org', 'viewer', 'expired', 'global.controlled'),
					grant('grant-5', 'ed@example.org', 'viewer', 'lapsed', 'global.controlled'),
					grant('grant-6', 'fu@example.org', 'viewer', 'revoked', 'global.controlled'),
				]),
			),
		);

		const removable = async (email: string): Promise<boolean> =>
			within(await screen.findByRole('row', { name: new RegExp(email.replace('.', '\\.')) })).queryByRole(
				'button',
				{
					name: 'Remove access',
				},
			) !== null;
		expect(await removable('ana@example.org')).toBe(true);
		expect(await removable('bo@example.org')).toBe(true);
		expect(await removable('cy@example.org')).toBe(true);
		expect(await removable('di@example.org')).toBe(true);
		expect(await removable('ed@example.org')).toBe(true);
		expect(await removable('fu@example.org')).toBe(false);
	});

	describe('giving access', () => {
		it('gives the chosen role on the chosen category to a person named by email, then shows the list again', async () => {
			const user = userEvent.setup();
			const listed: Grant[][] = [
				[],
				[grant('grant-9', 'ana@example.org', 'viewer', 'pending', 'global.controlled')],
			];
			const host = fakeHost(
				studyRoutes([], {
					'GET /admin/resources/STUDY-A1/grants': () => answer(200, { grants: listed.shift() ?? [] }),
					'POST /admin/grants': () => answer(201, { grants: [] }),
				}),
			);
			renderScreen(host);

			await user.type(await screen.findByLabelText('Email'), 'ana@example.org');
			await user.selectOptions(screen.getByLabelText('Role'), 'viewer');
			await user.selectOptions(screen.getByLabelText('Category'), 'global.controlled');
			await user.click(screen.getByRole('button', { name: 'Give access' }));

			expect(await screen.findByRole('row', { name: /ana@example\.org/ })).toBeTruthy();
			expect(screen.getByRole('status').textContent).toBe(REQUEST_SENT);
			expect(host.requests.find((request) => request.method === 'POST')).toMatchObject({
				body: {
					categories: ['global.controlled'],
					holder: { email: 'ana@example.org' },
					resource: 'STUDY-A1',
					role: 'viewer',
				},
				path: '/admin/grants',
			});
		});

		it('offers the global categories to a resource with none of its own', async () => {
			const user = userEvent.setup();
			renderScreen(fakeHost(studyRoutes([])));

			await user.selectOptions(await screen.findByLabelText('Role'), 'viewer');

			const offered = within(screen.getByLabelText('Category'))
				.getAllByRole('option')
				.map((option) => option.getAttribute('value'));
			expect(offered).toEqual(['', 'global.controlled', 'global.unmarked']);
		});

		it("offers the resource's own categories after the global ones", async () => {
			const user = userEvent.setup();
			renderScreen(
				fakeHost(
					studyRoutes([], {
						'GET /admin/resources/STUDY-A1': () =>
							answer(200, { ...RESOURCE, categories: ['resource.restricted'] }),
					}),
				),
			);

			await user.selectOptions(await screen.findByLabelText('Role'), 'viewer');

			const offered = within(screen.getByLabelText('Category'))
				.getAllByRole('option')
				.map((option) => option.getAttribute('value'));
			expect(offered).toEqual(['', 'global.controlled', 'global.unmarked', 'resource.restricted']);
		});

		it('confirms a request answered for an address alike whether or not an account holds it', async () => {
			const user = userEvent.setup();
			renderScreen(
				fakeHost(
					studyRoutes([], {
						'POST /admin/grants': () =>
							answer(202, {
								categories: ['global.controlled'],
								email: 'ana@example.org',
								kind: 'grantByAddress',
								resource: 'STUDY-A1',
								role: 'viewer',
							}),
					}),
				),
			);

			await user.type(await screen.findByLabelText('Email'), 'ana@example.org');
			await user.selectOptions(screen.getByLabelText('Role'), 'viewer');
			await user.selectOptions(screen.getByLabelText('Category'), 'global.controlled');
			await user.click(screen.getByRole('button', { name: 'Give access' }));

			expect((await screen.findByRole('status')).textContent).toBe(REQUEST_SENT);
		});

		it('sends no category, and asks for none, for a role that takes none', async () => {
			const user = userEvent.setup();
			const host = fakeHost(studyRoutes([], { 'POST /admin/grants': () => answer(201, { grants: [] }) }));
			renderScreen(host);

			await user.type(await screen.findByLabelText('Email'), 'ana@example.org');
			await user.selectOptions(screen.getByLabelText('Role'), 'owner');

			expect(screen.queryByLabelText('Category')).toBeNull();
			await user.click(screen.getByRole('button', { name: 'Give access' }));
			await screen.findByRole('status');
			const sent = host.requests.find((request) => request.method === 'POST');
			expect(sent?.body).toEqual({ holder: { email: 'ana@example.org' }, resource: 'STUDY-A1', role: 'owner' });
		});

		it("shows the refusal's message in the instance's words and keeps what was typed", async () => {
			const user = userEvent.setup();
			renderScreen(
				fakeHost(studyRoutes([], { 'POST /admin/grants': () => answer(409, { code: 'alreadyHolds' }) })),
			);

			await user.type(await screen.findByLabelText('Email'), 'ana@example.org');
			await user.selectOptions(screen.getByLabelText('Role'), 'viewer');
			await user.selectOptions(screen.getByLabelText('Category'), 'global.controlled');
			await user.click(screen.getByRole('button', { name: 'Give access' }));

			expect((await screen.findByRole('alert')).textContent).toContain('on this study for this category');
			expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('ana@example.org');
		});

		it('restores what was typed after a step-up sign-in that left the page, with the note saying so', async () => {
			sessionStorage.setItem(
				`usher-management-ui:draft:${SCREEN}`,
				JSON.stringify({
					fields: { category: 'global.controlled', email: 'ana@example.org', role: 'viewer' },
					operation: 'createGrant',
					owner: 'owner-a',
					savedAt: Date.now(),
				}),
			);
			render(
				<ManagementUiProvider
					host={fakeHost(studyRoutes([]), { draftOwner: () => 'owner-a' })}
					roles={ROLES}
					vocabulary={VOCABULARY}
				>
					<ResourceGrantsScreen
						externalId="STUDY-A1"
						resourcesHref="/manage"
					/>
				</ManagementUiProvider>,
			);

			expect(
				await screen.findByText('Your earlier entry has been restored. Review it and send it again.'),
			).toBeTruthy();
			expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('ana@example.org');
			expect((screen.getByLabelText('Role') as HTMLSelectElement).value).toBe('viewer');
			expect((screen.getByLabelText('Category') as HTMLSelectElement).value).toBe('global.controlled');
			expect(sessionStorage.getItem(`usher-management-ui:draft:${SCREEN}`)).toBeNull();
		});
	});

	describe('removing access', () => {
		it('asks for a reason, sends it, then shows the list again', async () => {
			const user = userEvent.setup();
			const listed: Grant[][] = [
				[grant('grant-1', 'ana@example.org', 'viewer', 'accepted', 'global.controlled')],
				[],
			];
			const host = fakeHost(
				studyRoutes([], {
					'DELETE /admin/grants/grant-1': () => answer(200, {}),
					'GET /admin/resources/STUDY-A1/grants': () => answer(200, { grants: listed.shift() ?? [] }),
				}),
			);
			renderScreen(host);

			const row = await screen.findByRole('row', { name: /ana@example\.org/ });
			await user.click(within(row).getByRole('button', { name: 'Remove access' }));
			await user.selectOptions(screen.getByLabelText('Reason'), 'grantedInError');
			await user.click(screen.getByRole('button', { name: 'Confirm removal' }));

			expect(await screen.findByText('No people have access to this study yet.')).toBeTruthy();
			expect(screen.getByRole('status').textContent).toBe('Access removed.');
			expect(host.requests.find((request) => request.method === 'DELETE')).toMatchObject({
				body: { reason: 'grantedInError' },
				path: '/admin/grants/grant-1',
			});
		});

		it('sends nothing until a reason is chosen', async () => {
			const user = userEvent.setup();
			const host = fakeHost(
				studyRoutes([grant('grant-1', 'ana@example.org', 'viewer', 'accepted', 'global.controlled')]),
			);
			renderScreen(host);

			const row = await screen.findByRole('row', { name: /ana@example\.org/ });
			await user.click(within(row).getByRole('button', { name: 'Remove access' }));
			await user.click(screen.getByRole('button', { name: 'Confirm removal' }));

			expect(host.requests.some((request) => request.method === 'DELETE')).toBe(false);
		});

		it('lists the reasons by their labels', async () => {
			const user = userEvent.setup();
			renderScreen(
				fakeHost(studyRoutes([grant('grant-1', 'ana@example.org', 'viewer', 'accepted', 'global.controlled')])),
			);

			const row = await screen.findByRole('row', { name: /ana@example\.org/ });
			await user.click(within(row).getByRole('button', { name: 'Remove access' }));

			const labels = within(screen.getByLabelText('Reason'))
				.getAllByRole('option')
				.map((option) => option.textContent);
			expect(labels).toContain('Requested by the person themselves');
			expect(labels).toContain('Granted in error');
		});

		it('keeps the access when the person changes their mind', async () => {
			const user = userEvent.setup();
			const host = fakeHost(
				studyRoutes([grant('grant-1', 'ana@example.org', 'viewer', 'accepted', 'global.controlled')]),
			);
			renderScreen(host);

			const row = await screen.findByRole('row', { name: /ana@example\.org/ });
			await user.click(within(row).getByRole('button', { name: 'Remove access' }));
			await user.click(screen.getByRole('button', { name: 'Keep access' }));

			expect(screen.queryByLabelText('Reason')).toBeNull();
			expect(host.requests.some((request) => request.method === 'DELETE')).toBe(false);
		});

		it('reopens the removal with its reason after a step-up sign-in that left the page', async () => {
			sessionStorage.setItem(
				`usher-management-ui:draft:${SCREEN}`,
				JSON.stringify({
					fields: { grantId: 'grant-1', reason: 'accessReview' },
					operation: 'revokeGrant',
					owner: 'owner-a',
					savedAt: Date.now(),
				}),
			);
			render(
				<ManagementUiProvider
					host={fakeHost(
						studyRoutes([grant('grant-1', 'ana@example.org', 'viewer', 'accepted', 'global.controlled')]),
						{
							draftOwner: () => 'owner-a',
						},
					)}
					roles={ROLES}
					vocabulary={VOCABULARY}
				>
					<ResourceGrantsScreen
						externalId="STUDY-A1"
						resourcesHref="/manage"
					/>
				</ManagementUiProvider>,
			);

			expect(
				await screen.findByText('Your earlier entry has been restored. Review it and send it again.'),
			).toBeTruthy();
			expect(((await screen.findByLabelText('Reason')) as HTMLSelectElement).value).toBe('accessReview');
		});
	});
});
