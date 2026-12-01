// @vitest-environment node
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { ManagementHost } from '../managementApi/hostInterface.js';
import { ManagementUiProvider } from '../ManagementUiProvider.js';
import { ResourceGrantsScreen } from './ResourceGrantsScreen.js';
import { ResourcesScreen } from './ResourcesScreen.js';

const HOST: ManagementHost = {
	request: () => new Promise(() => undefined),
	stepUp: async () => 'completed',
};

describe('the screens on the server', () => {
	it('renders the resources screen loading, sending nothing while rendering', () => {
		const sent: unknown[] = [];
		const recording: ManagementHost = {
			...HOST,
			request: (request) => {
				sent.push(request);
				return new Promise(() => undefined);
			},
		};
		const html = renderToString(
			<ManagementUiProvider
				host={recording}
				roles={[]}
			>
				<ResourcesScreen resourceHref={(externalId) => `/manage/${externalId}`} />
			</ManagementUiProvider>,
		);

		expect(html).toContain('Resources');
		expect(html).toContain('Loading');
		expect(sent).toEqual([]);
	});

	it("renders a resource's grants screen loading, with its link back", () => {
		const html = renderToString(
			<ManagementUiProvider
				host={HOST}
				roles={[]}
			>
				<ResourceGrantsScreen
					externalId="STUDY-A1"
					resourcesHref="/manage"
				/>
			</ManagementUiProvider>,
		);

		expect(html).toContain('href="/manage"');
		expect(html).toContain('Loading');
	});
});
