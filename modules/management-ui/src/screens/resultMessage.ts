import type { RequestResult } from '../managementApi/sendRequest.js';
import type { ManagementUi } from '../ManagementUiProvider.js';

/**
 * What a screen shows for a request that did not succeed, in the instance's words; `undefined` for an
 * answer, and for a request the screen withdrew itself.
 *
 * @param ui the provider's text.
 * @param result what sending the request came to.
 */
export const resultMessage = (ui: ManagementUi, result: RequestResult): string | undefined => {
	switch (result.kind) {
		case 'aborted':
		case 'answered':
			return undefined;
		case 'refused':
			return ui.problemMessage(result.code);
		case 'signedOut':
			return ui.text('signedOut');
		case 'stepUpAbandoned':
			return ui.text('stepUpAbandoned');
		case 'stepUpUnreadable':
			return ui.text('stepUpUnreadable');
		case 'unreachable':
			return ui.text('unreachable');
	}
};
