import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';

import type { ScreenTextKey } from '../labels/screenText.js';
import { managementPath } from '../managementApi/managementPath.js';
import {
	GRANT_REVOCATION_REASONS,
	type CategoryList,
	type Grant,
	type GrantCreation,
	type GrantPage,
	type GrantRevocationReason,
	type GrantState,
	type Resource,
} from '../managementApi/types.js';
import { useManagementUi } from '../ManagementUiProvider.js';
import { resultMessage } from './resultMessage.js';

/** What a host gives one resource's grants screen. */
export interface ResourceGrantsScreenProps {
	/** The resource's externalId. */
	externalId: string;

	/** The host's address for the resources screen, which the screen links back to. */
	resourcesHref: string;
}

type Loaded =
	| { kind: 'failed'; message: string }
	| { kind: 'loading' }
	| {
			/** The categories a grant may cover: the global ones, then the resource's own. */
			categories: readonly string[];
			grants: readonly Grant[];
			kind: 'ready';
			next: string | undefined;
			resource: Resource;
	  };

interface GiveAccessFields {
	category: string;
	email: string;
	role: string;
}

interface Removal {
	grantId: string;
	reason: GrantRevocationReason | '';
}

type Notice = { kind: 'done'; text: string } | { kind: 'failed'; text: string } | undefined;

const EMPTY_FORM: GiveAccessFields = { category: '', email: '', role: '' };

const REMOVABLE_STATES: ReadonlySet<GrantState> = new Set(['accepted', 'pending']);

const STATE_TEXT: Readonly<Record<GrantState, ScreenTextKey>> = {
	accepted: 'stateAccepted',
	declined: 'stateDeclined',
	expired: 'stateExpired',
	pending: 'statePending',
	revoked: 'stateRevoked',
};

const isReason = (value: string): value is GrantRevocationReason =>
	(GRANT_REVOCATION_REASONS as readonly string[]).includes(value);

/**
 * One resource's grants, a page at a time, with a form giving a role to a person named by email and a
 * way to remove a grant for a chosen reason. A change sent before a step-up sign-in that leaves the
 * page is restored into its form on return, never sent again by itself.
 *
 * @param props the screen's props.
 */
export const ResourceGrantsScreen = ({ externalId, resourcesHref }: ResourceGrantsScreenProps): ReactNode => {
	const ui = useManagementUi();
	const uiRef = useRef(ui);
	const formId = useId();
	const screenKey = `grants:${externalId}`;
	const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
	const [form, setForm] = useState<GiveAccessFields>(EMPTY_FORM);
	const [removal, setRemoval] = useState<Removal | undefined>(undefined);
	const [restored, setRestored] = useState(false);
	const [formNotice, setFormNotice] = useState<Notice>(undefined);
	const [removalNotice, setRemovalNotice] = useState<Notice>(undefined);
	const [sending, setSending] = useState(false);
	const controllers = useRef<AbortController[]>([]);

	useEffect(() => {
		uiRef.current = ui;
	});

	const withdrawable = useCallback((): AbortSignal => {
		const controller = new AbortController();
		controllers.current = [...controllers.current, controller];
		return controller.signal;
	}, []);

	const readGrants = useCallback(
		async (cursor?: string): Promise<GrantPage | string | undefined> => {
			const result = await uiRef.current.send({
				method: 'GET',
				path: managementPath('/admin/resources/{externalId}/grants', { externalId }),
				...(cursor === undefined ? {} : { query: { cursor } }),
				signal: withdrawable(),
			});
			return result.kind === 'answered' ? (result.body as GrantPage) : resultMessage(uiRef.current, result);
		},
		[externalId, withdrawable],
	);

	const showGrants = useCallback(async (): Promise<void> => {
		const page = await readGrants();
		if (typeof page === 'string') {
			setLoaded({ kind: 'failed', message: page });
			return;
		}
		if (page !== undefined) {
			setLoaded((current) =>
				current.kind === 'ready' ? { ...current, grants: page.grants, next: page.next ?? undefined } : current,
			);
		}
	}, [readGrants]);

	useEffect(() => {
		const draft = uiRef.current.takeDraft(screenKey);
		if (draft?.operation === 'createGrant') {
			setForm({
				category: draft.fields['category'] ?? '',
				email: draft.fields['email'] ?? '',
				role: draft.fields['role'] ?? '',
			});
			setRestored(true);
		}
		const draftReason = draft?.fields['reason'] ?? '';
		const draftGrantId = draft?.fields['grantId'];
		if (draft?.operation === 'revokeGrant' && draftGrantId !== undefined) {
			setRemoval({ grantId: draftGrantId, reason: isReason(draftReason) ? draftReason : '' });
			setRestored(true);
		}
	}, [screenKey]);

	useEffect(() => {
		const load = async (): Promise<void> => {
			const [resourceResult, categoriesResult, page] = await Promise.all([
				uiRef.current.send({
					method: 'GET',
					path: managementPath('/admin/resources/{externalId}', { externalId }),
					signal: withdrawable(),
				}),
				uiRef.current.send({ method: 'GET', path: '/admin/categories', signal: withdrawable() }),
				readGrants(),
			]);
			const unread = [resourceResult, categoriesResult].find((result) => result.kind !== 'answered');
			if (unread !== undefined) {
				const message = resultMessage(uiRef.current, unread);
				if (message !== undefined) {
					setLoaded({ kind: 'failed', message });
				}
				return;
			}
			if (typeof page === 'string') {
				setLoaded({ kind: 'failed', message: page });
				return;
			}
			if (page !== undefined && resourceResult.kind === 'answered' && categoriesResult.kind === 'answered') {
				const resource = resourceResult.body as Resource;
				const globalNames = (categoriesResult.body as CategoryList).categories.map((category) => category.name);
				setLoaded({
					categories: [...new Set([...globalNames, ...resource.categories])],
					grants: page.grants,
					kind: 'ready',
					next: page.next ?? undefined,
					resource,
				});
			}
		};
		void load();
		return () => {
			controllers.current.forEach((controller) => controller.abort());
			controllers.current = [];
		};
	}, [externalId, readGrants, withdrawable]);

	const showMore = async (cursor: string): Promise<void> => {
		const page = await readGrants(cursor);
		if (typeof page === 'string') {
			setLoaded({ kind: 'failed', message: page });
			return;
		}
		if (page !== undefined) {
			setLoaded((current) =>
				current.kind === 'ready'
					? { ...current, grants: [...current.grants, ...page.grants], next: page.next ?? undefined }
					: current,
			);
		}
	};

	const chosenRole = ui.roles.find((role) => role.name === form.role);

	const giveAccess = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
		event.preventDefault();
		const takesCategory = chosenRole?.takesCategories === true;
		const body = {
			...(takesCategory && form.category !== '' ? { categories: [form.category] } : {}),
			holder: { email: form.email.trim() },
			resource: externalId,
			role: form.role,
		} satisfies GrantCreation;
		setSending(true);
		setFormNotice(undefined);
		setRestored(false);
		const result = await uiRef.current.send(
			{ body, method: 'POST', path: '/admin/grants' },
			{
				fields: { category: takesCategory ? form.category : '', email: form.email, role: form.role },
				operation: 'createGrant',
				screen: screenKey,
			},
		);
		setSending(false);
		if (result.kind === 'answered') {
			setForm(EMPTY_FORM);
			setFormNotice({ kind: 'done', text: uiRef.current.text('accessRequested') });
			await showGrants();
			return;
		}
		const message = resultMessage(uiRef.current, result);
		setFormNotice(message === undefined ? undefined : { kind: 'failed', text: message });
	};

	const removeAccess = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
		event.preventDefault();
		if (removal === undefined || removal.reason === '') {
			return;
		}
		setSending(true);
		setRemovalNotice(undefined);
		setRestored(false);
		const result = await uiRef.current.send(
			{
				body: { reason: removal.reason },
				method: 'DELETE',
				path: managementPath('/admin/grants/{grantId}', { grantId: removal.grantId }),
			},
			{
				fields: { grantId: removal.grantId, reason: removal.reason },
				operation: 'revokeGrant',
				screen: screenKey,
			},
		);
		setSending(false);
		if (result.kind === 'answered') {
			setRemoval(undefined);
			setRemovalNotice({ kind: 'done', text: uiRef.current.text('accessRemoved') });
			await showGrants();
			return;
		}
		const message = resultMessage(uiRef.current, result);
		setRemovalNotice(message === undefined ? undefined : { kind: 'failed', text: message });
	};

	const roleLabel = (name: string): string => ui.roles.find((role) => role.name === name)?.label ?? name;
	const removing =
		loaded.kind === 'ready' && removal !== undefined
			? loaded.grants.find((grant) => grant.id === removal.grantId)
			: undefined;

	return (
		<section className="usher:flex usher:flex-col usher:gap-4">
			<a
				className="usher:underline"
				href={resourcesHref}
			>
				{ui.text('allResources')}
			</a>
			{loaded.kind === 'loading' && <p aria-busy="true">{ui.text('loading')}</p>}
			{loaded.kind === 'failed' && <p role="alert">{loaded.message}</p>}
			{loaded.kind === 'ready' && (
				<>
					<h2 className="usher:text-xl usher:font-medium">{loaded.resource.displayName}</h2>
					{restored && <p>{ui.text('draftRestored')}</p>}
					<h3 className="usher:text-lg usher:font-medium">{ui.text('grantsTitle')}</h3>
					{loaded.grants.length === 0 && <p>{ui.text('grantsEmpty')}</p>}
					{loaded.grants.length > 0 && (
						<table className="usher:w-full usher:text-left">
							<thead>
								<tr>
									<th scope="col">{ui.text('emailLabel')}</th>
									<th scope="col">{ui.text('roleLabel')}</th>
									<th scope="col">{ui.text('categoryLabel')}</th>
									<th scope="col">{ui.text('stateColumn')}</th>
									<th scope="col">{ui.text('actionColumn')}</th>
								</tr>
							</thead>
							<tbody>
								{loaded.grants.map((grant) => (
									<tr key={grant.id}>
										<td>{grant.holder.email ?? grant.holder.subject}</td>
										<td>{roleLabel(grant.role)}</td>
										<td>{grant.category ?? ui.text('wholeResource')}</td>
										<td>{ui.text(STATE_TEXT[grant.state])}</td>
										<td>
											{REMOVABLE_STATES.has(grant.state) && (
												<button
													className="usher:rounded-md usher:border usher:px-2 usher:py-1"
													onClick={() => {
														setRemoval({ grantId: grant.id, reason: '' });
														setRemovalNotice(undefined);
													}}
													type="button"
												>
													{ui.text('removeAccess')}
												</button>
											)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
					{loaded.next !== undefined && (
						<button
							className="usher:self-start usher:rounded-md usher:border usher:px-3 usher:py-2"
							onClick={() => {
								if (loaded.next !== undefined) {
									void showMore(loaded.next);
								}
							}}
							type="button"
						>
							{ui.text('showMore')}
						</button>
					)}
					{removalNotice?.kind === 'done' && <p role="status">{removalNotice.text}</p>}
					{removing !== undefined && removal !== undefined && (
						<form
							className="usher:flex usher:flex-col usher:gap-2"
							onSubmit={(event) => void removeAccess(event)}
						>
							<p>{removing.holder.email ?? removing.holder.subject}</p>
							<label htmlFor={`${formId}-reason`}>{ui.text('reasonLabel')}</label>
							<select
								id={`${formId}-reason`}
								onChange={(event) =>
									setRemoval({
										grantId: removal.grantId,
										reason: isReason(event.target.value) ? event.target.value : '',
									})
								}
								required
								value={removal.reason}
							>
								<option value="">{ui.text('reasonPlaceholder')}</option>
								{GRANT_REVOCATION_REASONS.map((reason) => (
									<option
										key={reason}
										value={reason}
									>
										{ui.reasonLabel(reason)}
									</option>
								))}
							</select>
							{removalNotice?.kind === 'failed' && <p role="alert">{removalNotice.text}</p>}
							<div className="usher:flex usher:gap-2">
								<button
									className="usher:rounded-md usher:border usher:px-3 usher:py-2"
									disabled={sending}
									type="submit"
								>
									{ui.text('removeConfirm')}
								</button>
								<button
									className="usher:rounded-md usher:px-3 usher:py-2"
									onClick={() => setRemoval(undefined)}
									type="button"
								>
									{ui.text('removeCancel')}
								</button>
							</div>
						</form>
					)}
					<form
						className="usher:flex usher:flex-col usher:gap-2"
						onSubmit={(event) => void giveAccess(event)}
					>
						<h3 className="usher:text-lg usher:font-medium">{ui.text('giveAccess')}</h3>
						<label htmlFor={`${formId}-email`}>{ui.text('emailLabel')}</label>
						<input
							autoComplete="off"
							id={`${formId}-email`}
							onChange={(event) => setForm({ ...form, email: event.target.value })}
							required
							type="email"
							value={form.email}
						/>
						<label htmlFor={`${formId}-role`}>{ui.text('roleLabel')}</label>
						<select
							id={`${formId}-role`}
							onChange={(event) => setForm({ ...form, category: '', role: event.target.value })}
							required
							value={form.role}
						>
							<option value="">{ui.text('rolePlaceholder')}</option>
							{ui.roles.map((role) => (
								<option
									key={role.name}
									value={role.name}
								>
									{role.label}
								</option>
							))}
						</select>
						{chosenRole?.takesCategories === true && (
							<>
								<label htmlFor={`${formId}-category`}>{ui.text('categoryLabel')}</label>
								<select
									id={`${formId}-category`}
									onChange={(event) => setForm({ ...form, category: event.target.value })}
									required
									value={form.category}
								>
									<option value="">{ui.text('categoryPlaceholder')}</option>
									{loaded.categories.map((category) => (
										<option
											key={category}
											value={category}
										>
											{category}
										</option>
									))}
								</select>
							</>
						)}
						{formNotice !== undefined && (
							<p role={formNotice.kind === 'done' ? 'status' : 'alert'}>{formNotice.text}</p>
						)}
						<button
							className="usher:self-start usher:rounded-md usher:border usher:px-3 usher:py-2"
							disabled={sending}
							type="submit"
						>
							{ui.text('giveAccess')}
						</button>
					</form>
				</>
			)}
		</section>
	);
};
