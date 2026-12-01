// @vitest-environment node
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ManagementUiProvider } from './ManagementUiProvider.js';

describe('ManagementUiProvider on the server', () => {
	it('renders where there is no window and no sessionStorage', () => {
		const html = renderToString(
			<ManagementUiProvider
				host={{
					request: async () => ({ body: {}, header: () => null, status: 200 }),
					stepUp: async () => 'completed',
				}}
				roles={[]}
			>
				<p>inside</p>
			</ManagementUiProvider>,
		);

		expect(html).toContain('usher-root');
		expect(html).toContain('inside');
	});
});
