import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { Resource, ResourcePage } from '../managementApi/types.js';
import { useManagementUi } from '../ManagementUiProvider.js';
import { resultMessage } from './resultMessage.js';

/** What a host gives the resources screen. */
export interface ResourcesScreenProps {
	/**
	 * The host's address for one resource's grants screen, which each resource's name links to.
	 *
	 * @param externalId the resource's externalId.
	 */
	resourceHref: (externalId: string) => string;
}

type Listing =
	| { kind: 'failed'; message: string }
	| { kind: 'loading' }
	| { kind: 'ready'; loadingMore: boolean; next: string | undefined; resources: readonly Resource[] };

/**
 * The resources the person signed in may manage, each linking to its grants screen, a page at a time.
 * It shows no count, of resources, grants or holders.
 *
 * @param props the screen's props.
 */
export const ResourcesScreen = ({ resourceHref }: ResourcesScreenProps): ReactNode => {
	const ui = useManagementUi();
	const uiRef = useRef(ui);
	const [listing, setListing] = useState<Listing>({ kind: 'loading' });
	const moreController = useRef<AbortController | undefined>(undefined);

	useEffect(() => {
		uiRef.current = ui;
	});

	useEffect(() => {
		const controller = new AbortController();
		void uiRef.current
			.send({ method: 'GET', path: '/admin/resources', signal: controller.signal })
			.then((result) => {
				if (result.kind === 'answered') {
					const page = result.body as ResourcePage;
					setListing({
						kind: 'ready',
						loadingMore: false,
						next: page.next ?? undefined,
						resources: page.resources,
					});
					return;
				}
				const message = resultMessage(uiRef.current, result);
				if (message !== undefined) {
					setListing({ kind: 'failed', message });
				}
			});
		return () => {
			controller.abort();
			moreController.current?.abort();
		};
	}, []);

	const showMore = (cursor: string): void => {
		const controller = new AbortController();
		moreController.current = controller;
		setListing((current) => (current.kind === 'ready' ? { ...current, loadingMore: true } : current));
		void uiRef.current
			.send({ method: 'GET', path: '/admin/resources', query: { cursor }, signal: controller.signal })
			.then((result) => {
				if (result.kind === 'answered') {
					const page = result.body as ResourcePage;
					setListing((current) =>
						current.kind === 'ready'
							? {
									kind: 'ready',
									loadingMore: false,
									next: page.next ?? undefined,
									resources: [...current.resources, ...page.resources],
								}
							: current,
					);
					return;
				}
				const message = resultMessage(uiRef.current, result);
				if (message !== undefined) {
					setListing({ kind: 'failed', message });
				}
			});
	};

	return (
		<section className="usher:flex usher:flex-col usher:gap-4">
			<h2 className="usher:text-xl usher:font-medium">{ui.text('resourcesTitle')}</h2>
			{listing.kind === 'loading' && <p aria-busy="true">{ui.text('loading')}</p>}
			{listing.kind === 'failed' && <p role="alert">{listing.message}</p>}
			{listing.kind === 'ready' && listing.resources.length === 0 && <p>{ui.text('resourcesEmpty')}</p>}
			{listing.kind === 'ready' && listing.resources.length > 0 && (
				<table className="usher:w-full usher:text-left">
					<thead>
						<tr>
							<th scope="col">{ui.text('nameColumn')}</th>
							<th scope="col">{ui.text('identifierColumn')}</th>
						</tr>
					</thead>
					<tbody>
						{listing.resources.map((resource) => (
							<tr key={resource.externalId}>
								<td>
									<a
										className="usher:underline"
										href={resourceHref(resource.externalId)}
									>
										{resource.displayName}
									</a>
								</td>
								<td>{resource.externalId}</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
			{listing.kind === 'ready' && listing.next !== undefined && (
				<button
					className="usher:self-start usher:rounded-md usher:border usher:px-3 usher:py-2"
					disabled={listing.loadingMore}
					onClick={() => {
						if (listing.next !== undefined) {
							showMore(listing.next);
						}
					}}
					type="button"
				>
					{ui.text('showMore')}
				</button>
			)}
		</section>
	);
};
