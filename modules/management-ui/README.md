# @overture-stack/usher-management-ui

Usher's management UI: components a host portal mounts to let administrators and resource owners manage who holds access to what. It calls the Usher Management API only through one function the host injects, so the host decides how each call reaches Usher and holds every credential.

The host imports the stylesheet itself:

```ts
import '@overture-stack/usher-management-ui/style.css';
```

The JavaScript entry imports no CSS, so it loads in plain Node and a host takes the stylesheet through one import only. The stylesheet carries no global reset: its rules apply inside an element with the `usher-root` class, its utility classes carry the `usher:` prefix, and its colours and radii are custom properties named `--usher-*`, which a host sets to theme it.

## Usage

Each screen renders inside `ManagementUiProvider`, which takes the host, the roles a grant may give and the instance's words. `startSignIn` and `currentPersonKey` stand for the host's own functions.

```tsx
import {
	ManagementUiProvider,
	ResourceGrantsScreen,
	ResourcesScreen,
	type ManagementHost,
	type RoleOption,
} from '@overture-stack/usher-management-ui';
import '@overture-stack/usher-management-ui/style.css';
import { currentPersonKey, startSignIn } from './session';

const roles: readonly RoleOption[] = [
	{ label: 'Owner', name: 'owner', takesCategories: false },
	{ label: 'Viewer', name: 'viewer', takesCategories: true },
];

const vocabulary = {
	resource: { indefinite: 'a study', plural: 'studies', singular: 'study' },
};

const host: ManagementHost = {
	draftOwner: () => currentPersonKey(),
	request: async (request) => {
		const search = new URLSearchParams(request.query ?? {}).toString();
		const response = await fetch(`/api/usher${request.path}${search === '' ? '' : `?${search}`}`, {
			body: request.body === undefined ? undefined : JSON.stringify(request.body),
			headers: request.body === undefined ? undefined : { 'Content-Type': 'application/json' },
			method: request.method,
			signal: request.signal,
		});
		const text = await response.text();
		return {
			body: text === '' ? undefined : JSON.parse(text),
			header: (name) => response.headers.get(name),
			status: response.status,
		};
	},
	stepUp: (challenge) => startSignIn(challenge.acrValues),
};

export const ResourcesPage = () => (
	<ManagementUiProvider host={host} roles={roles} vocabulary={vocabulary}>
		<ResourcesScreen resourceHref={(externalId) => `/manage/${encodeURIComponent(externalId)}`} />
	</ManagementUiProvider>
);

export const ResourceGrantsPage = ({ externalId }: { externalId: string }) => (
	<ManagementUiProvider host={host} roles={roles} vocabulary={vocabulary}>
		<ResourceGrantsScreen externalId={externalId} resourcesHref="/manage" />
	</ManagementUiProvider>
);
```

- The proxy behind `/api/usher` attaches the person's access token, so the page never holds it, and forwards only the operations in `MANAGEMENT_UI_OPERATIONS`, which this package exports: the ones its screens call.
- `draftOwner` answers an opaque key for the person signed in, such as a hash of their subject, never the subject itself or an email address.
- The host names the roles, since the Management API lists none: each role's name, its label, and whether a grant of it covers a record category.
- `vocabulary`, `screenText`, `problemMessages` and `revocationReasonLabels` replace the package's words.
- The screens link with plain `href`s, from `resourceHref` and `resourcesHref`, so following one loads the host's page.
- A host testing with Jest has it transform this package and the ES modules it loads, rather than skip them: `transformIgnorePatterns` exempts `@overture-stack/usher-management-ui`, `@base-ui`, `@floating-ui`, `reselect`, `use-sync-external-store` and `tabbable`.
