import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ManagementHost, ManagementResponse } from './managementApi/hostInterface.js';
import type { RequestDraft, RequestResult } from './managementApi/sendRequest.js';
import { ManagementUiProvider, useManagementUi, type ManagementUi } from './ManagementUiProvider.js';

const STEP_UP_HEADER = 'Bearer error="insufficient_user_authentication", acr_values="gold", max_age=300';

const response = (
	status: number,
	body: unknown,
	headers: Readonly<Record<string, string>> = {},
): ManagementResponse => ({
	body,
	header: (name) =>
		Object.entries(headers).find(([headerName]) => headerName.toLowerCase() === name.toLowerCase())?.[1] ?? null,
	status,
});

const host = (overrides: Partial<ManagementHost> = {}): ManagementHost => ({
	request: async () => response(200, {}),
	stepUp: async () => 'completed',
	...overrides,
});

const ROLES = [
	{ label: 'Can view', name: 'viewer', takesCategories: true },
	{ label: 'Owns it', name: 'owner', takesCategories: false },
];

// Renders the provider around a probe, giving back what the probe's hook answered.
const renderWithProbe = (props: Partial<Parameters<typeof ManagementUiProvider>[0]> = {}): { ui: ManagementUi } => {
	const seen: { ui?: ManagementUi } = {};
	const Probe = (): null => {
		seen.ui = useManagementUi();
		return null;
	};
	render(
		<ManagementUiProvider
			host={host()}
			roles={ROLES}
			{...props}
		>
			<Probe />
		</ManagementUiProvider>,
	);
	const { ui } = seen;
	if (ui === undefined) {
		throw new Error('the probe did not render');
	}
	return { ui };
};

afterEach(() => {
	cleanup();
	sessionStorage.clear();
	vi.restoreAllMocks();
});

describe('ManagementUiProvider', () => {
	it("renders its children inside the element the stylesheet's rules apply in", () => {
		render(
			<ManagementUiProvider
				host={host()}
				roles={ROLES}
			>
				<p>inside</p>
			</ManagementUiProvider>,
		);

		expect(screen.getByText('inside').closest('.usher-root')).not.toBeNull();
	});

	it('refuses to render a host without a request function', () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const incomplete = { stepUp: async () => 'completed' } as unknown as ManagementHost;

		expect(() =>
			render(
				<ManagementUiProvider
					host={incomplete}
					roles={ROLES}
				/>,
			),
		).toThrow('The management UI needs a host with request and stepUp functions.');
	});

	it('refuses to render a host without a stepUp function', () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const incomplete = { request: async () => response(200, {}) } as unknown as ManagementHost;

		expect(() =>
			render(
				<ManagementUiProvider
					host={incomplete}
					roles={ROLES}
				/>,
			),
		).toThrow('The management UI needs a host with request and stepUp functions.');
	});

	it('refuses its hook outside the provider', () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const Probe = (): null => {
			useManagementUi();
			return null;
		};

		expect(() => render(<Probe />)).toThrow('The management UI is used outside its ManagementUiProvider.');
	});

	it('gives the roles as the host named them', () => {
		expect(renderWithProbe().ui.roles).toEqual(ROLES);
	});

	it("replaces only the nouns the host's vocabulary names", () => {
		const { ui } = renderWithProbe({
			vocabulary: { resource: { indefinite: 'a study', plural: 'studies', singular: 'study' } },
		});

		expect(ui.vocabulary.resource.plural).toBe('studies');
		expect(ui.vocabulary.owner.plural).toBe('owners');
	});

	it("shows a labelled code's message in the instance's words", () => {
		const { ui } = renderWithProbe({
			vocabulary: { grant: { indefinite: 'an access', plural: 'accesses', singular: 'access' } },
		});

		expect(ui.problemMessage('doesNotHold')).toBe(
			'This access is already revoked or has expired. Reload the list to see its current state.',
		);
	});

	it("shows the host's own message for a code it replaces", () => {
		const { ui } = renderWithProbe({ problemMessages: { doesNotHold: 'Already gone.' } });

		expect(ui.problemMessage('doesNotHold')).toBe('Already gone.');
	});

	it('shows the generic message for a code with no message of its own, or none at all', () => {
		const { ui } = renderWithProbe();
		const generic = 'The access service could not complete this request. Reload the page and try again.';

		expect(ui.problemMessage('somethingNew')).toBe(generic);
		expect(ui.problemMessage(undefined)).toBe(generic);
		expect(ui.problemMessage('toString')).toBe(generic);
	});

	it("shows the host's own screen text for a key it replaces", () => {
		const { ui } = renderWithProbe({ screenText: { signedOut: 'Your session ended.' } });

		expect(ui.text('signedOut')).toBe('Your session ended.');
		expect(ui.text('unreachable')).toBe(
			'The access service cannot be reached. Check your connection and try again.',
		);
	});

	describe('on a step-up refusal', () => {
		const stepUpThenAnswer = (): ManagementHost['request'] => {
			const answers = [response(401, { code: 'stepUpRequired' }, { 'WWW-Authenticate': STEP_UP_HEADER })];
			return async () => answers.shift() ?? response(204, undefined);
		};

		const DRAFT = {
			fields: { reason: 'grantedInError' },
			operation: 'revokeGrant',
			screen: 'grants:STUDY-A1',
		} satisfies RequestDraft;

		// A screen's stand-in: a button sending a revocation, recording each result it gets back.
		const renderSender = (
			managementHost: ManagementHost,
		): { results: RequestResult[]; uiOf: () => ManagementUi | undefined } => {
			const results: RequestResult[] = [];
			const seen: { ui?: ManagementUi } = {};
			const Sender = (): ReactNode => {
				const ui = useManagementUi();
				seen.ui = ui;
				return (
					<button
						onClick={() => {
							void ui
								.send(
									{
										body: { reason: 'grantedInError' },
										operation: 'revokeGrant',
										parameters: { grantId: 'grant-1' },
									},
									DRAFT,
								)
								.then((result) => results.push(result));
						}}
						type="button"
					>
						Revoke
					</button>
				);
			};
			render(
				<ManagementUiProvider
					host={managementHost}
					roles={ROLES}
				>
					<Sender />
				</ManagementUiProvider>,
			);
			return { results, uiOf: () => seen.ui };
		};

		it('explains the step-up in a dialog before signing in again', async () => {
			const user = userEvent.setup();
			const stepUp = vi.fn(async () => 'completed' as const);
			renderSender(host({ request: stepUpThenAnswer(), stepUp }));

			await user.click(screen.getByRole('button', { name: 'Revoke' }));

			const dialog = await screen.findByRole('alertdialog');
			expect(dialog.textContent).toContain('Sign in again');
			expect(dialog.textContent).toContain('This change needs a higher sign-in level than your current one.');
			expect(stepUp).not.toHaveBeenCalled();
		});

		it('signs in through the host and sends the request again when the person continues', async () => {
			const user = userEvent.setup();
			const stepUp = vi.fn(async () => 'completed' as const);
			const { results } = renderSender(host({ request: stepUpThenAnswer(), stepUp }));

			await user.click(screen.getByRole('button', { name: 'Revoke' }));
			await user.click(await screen.findByRole('button', { name: 'Continue' }));

			await waitFor(() => expect(results).toEqual([{ body: undefined, kind: 'answered', status: 204 }]));
			expect(stepUp).toHaveBeenCalledWith({ acrValues: 'gold', maxAgeSeconds: 300 });
			await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		});

		it('starts no sign-in and answers abandoned when the person cancels', async () => {
			const user = userEvent.setup();
			const stepUp = vi.fn(async () => 'completed' as const);
			const { results } = renderSender(host({ request: stepUpThenAnswer(), stepUp }));

			await user.click(screen.getByRole('button', { name: 'Revoke' }));
			await user.click(await screen.findByRole('button', { name: 'Cancel' }));

			await waitFor(() => expect(results).toEqual([{ kind: 'stepUpAbandoned' }]));
			expect(stepUp).not.toHaveBeenCalled();
		});

		it('answers abandoned when the person dismisses the dialog with Escape', async () => {
			const user = userEvent.setup();
			const stepUp = vi.fn(async () => 'completed' as const);
			const { results } = renderSender(host({ request: stepUpThenAnswer(), stepUp }));

			await user.click(screen.getByRole('button', { name: 'Revoke' }));
			await screen.findByRole('alertdialog');
			await user.keyboard('{Escape}');

			await waitFor(() => expect(results).toEqual([{ kind: 'stepUpAbandoned' }]));
			expect(stepUp).not.toHaveBeenCalled();
		});

		it("keeps the draft in sessionStorage under the host's draft owner while the sign-in is away", async () => {
			const user = userEvent.setup();
			const stepUp = vi.fn(() => new Promise<'completed'>(() => undefined));
			const { uiOf } = renderSender(host({ draftOwner: () => 'owner-a', request: stepUpThenAnswer(), stepUp }));

			await user.click(screen.getByRole('button', { name: 'Revoke' }));
			await user.click(await screen.findByRole('button', { name: 'Continue' }));
			await waitFor(() => expect(stepUp).toHaveBeenCalled());

			expect(uiOf()?.takeDraft(DRAFT.screen)).toEqual({ fields: DRAFT.fields, operation: 'revokeGrant' });
		});
	});
});
