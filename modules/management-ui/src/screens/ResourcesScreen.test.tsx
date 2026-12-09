import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { answer, fakeHost, type FakeHost } from '../../testing/peripherals/fakeHost.js';
import type { Resource } from '../managementApi/types.js';
import { ManagementUiProvider } from '../ManagementUiProvider.js';
import { ResourcesScreen } from './ResourcesScreen.js';

const resource = (externalId: string, displayName: string): Resource => ({
	accessLevel: 'grant',
	applications: [],
	categories: ['global.controlled'],
	curatorsReachStagedRecords: false,
	description: null,
	details: {},
	displayName,
	externalId,
	grantSummary: { owner: 7, viewer: 4321 },
	registeredAt: '2026-11-01T00:00:00Z',
	retired: false,
	suppressed: false,
	updatedAt: '2026-11-01T00:00:00Z',
});

const STUDIES = { resource: { indefinite: 'a study', plural: 'studies', singular: 'study' } };

const renderScreen = (host: FakeHost): void => {
	render(
		<ManagementUiProvider
			host={host}
			roles={[]}
			vocabulary={STUDIES}
		>
			<ResourcesScreen resourceHref={(externalId) => `/manage/${externalId}`} />
		</ManagementUiProvider>,
	);
};

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('ResourcesScreen', () => {
	it("lists each resource by name, linking to the host's page for it, with its identifier", async () => {
		renderScreen(
			fakeHost({
				'GET /admin/resources': () => answer(200, { resources: [resource('STUDY-A1', 'Coastal sampling')] }),
			}),
		);

		const link = await screen.findByRole('link', { name: 'Coastal sampling' });
		expect(link.getAttribute('href')).toBe('/manage/STUDY-A1');
		expect(screen.getByRole('row', { name: /Coastal sampling/ }).textContent).toContain('STUDY-A1');
	});

	it("titles the screen with the instance's word for resources", async () => {
		renderScreen(fakeHost({ 'GET /admin/resources': () => answer(200, { resources: [] }) }));

		expect(await screen.findByRole('heading', { name: 'Studies' })).toBeTruthy();
	});

	it('shows no count of grants or holders', async () => {
		renderScreen(
			fakeHost({
				'GET /admin/resources': () => answer(200, { resources: [resource('STUDY-A1', 'Coastal sampling')] }),
			}),
		);

		await screen.findByRole('link', { name: 'Coastal sampling' });
		expect(document.body.textContent).not.toMatch(/4321|\b7\b/);
	});

	it('says there is nothing to manage when the listing is empty, naming no count', async () => {
		renderScreen(fakeHost({ 'GET /admin/resources': () => answer(200, { resources: [] }) }));

		expect(await screen.findByText('There are no studies for you to manage here.')).toBeTruthy();
		expect(screen.queryByRole('table')).toBeNull();
	});

	it("shows the next page's resources after the first page's when asked, sending the page's cursor", async () => {
		const user = userEvent.setup();
		const host = fakeHost({
			'GET /admin/resources': (request) =>
				request.query?.['cursor'] === 'page-2'
					? answer(200, { next: null, resources: [resource('STUDY-B2', 'Harbour survey')] })
					: answer(200, { next: 'page-2', resources: [resource('STUDY-A1', 'Coastal sampling')] }),
		});
		renderScreen(host);

		await user.click(await screen.findByRole('button', { name: 'Show more' }));

		expect(await screen.findByRole('link', { name: 'Harbour survey' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Coastal sampling' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
		expect(host.requests.at(-1)?.query).toEqual({ cursor: 'page-2' });
	});

	it("shows the refusal's message when the listing is refused", async () => {
		renderScreen(fakeHost({ 'GET /admin/resources': () => answer(403, { code: 'noAuthorityOnResource' }) }));

		expect((await screen.findByRole('alert')).textContent).toBe(
			'You do not manage this study. Only its owners and platform administrators can make this change.',
		);
		expect(screen.queryByRole('table')).toBeNull();
	});

	it('shows that the access service cannot be reached when the host gets no answer', async () => {
		renderScreen(
			fakeHost(
				{},
				{
					request: async () => {
						throw new TypeError('Failed to fetch');
					},
				},
			),
		);

		expect((await screen.findByRole('alert')).textContent).toBe(
			'The access service cannot be reached. Check your connection and try again.',
		);
	});

	it('reads once, however often the host renders the provider with new props', async () => {
		const host = fakeHost({ 'GET /admin/resources': () => answer(200, { resources: [] }) });
		const tree = (): ReactNode => (
			<ManagementUiProvider
				host={host}
				roles={[]}
				vocabulary={{ ...STUDIES }}
			>
				<ResourcesScreen resourceHref={(externalId) => `/manage/${externalId}`} />
			</ManagementUiProvider>
		);
		const { rerender } = render(tree());
		await screen.findByText('There are no studies for you to manage here.');

		rerender(tree());
		rerender(tree());

		expect(host.requests).toHaveLength(1);
	});

	it('withdraws its read when it is removed', async () => {
		const signals: AbortSignal[] = [];
		const host = fakeHost(
			{},
			{
				request: (request) => {
					signals.push(request.signal ?? new AbortController().signal);
					return new Promise(() => undefined);
				},
			},
		);
		const { unmount } = render(
			<ManagementUiProvider
				host={host}
				roles={[]}
			>
				<ResourcesScreen resourceHref={(externalId) => `/manage/${externalId}`} />
			</ManagementUiProvider>,
		);

		unmount();

		expect(signals.length).toBeGreaterThan(0);
		expect(signals.every((signal) => signal.aborted)).toBe(true);
	});
});
