import { describe, expect, it } from 'vitest';

import { GRANT_REVOCATION_REASONS } from '../managementApi/types.js';
import { DEFAULT_REVOCATION_REASON_LABELS } from './revocationReasons.js';
import { DEFAULT_VOCABULARY, messageText, type Vocabulary } from './vocabulary.js';

const SAMPLE_VOCABULARY: Vocabulary = {
	...DEFAULT_VOCABULARY,
	holder: { indefinite: 'a tomp', plural: 'tomps', singular: 'tomp' },
	owner: { indefinite: 'an ulk', plural: 'ulks', singular: 'ulk' },
};

describe('the default revocation reason labels', () => {
	it('labels every reason the contract accepts, and no other', () => {
		expect(Object.keys(DEFAULT_REVOCATION_REASON_LABELS).sort()).toEqual([...GRANT_REVOCATION_REASONS].sort());
	});

	it('renders each as a short phrase with no full stop', () => {
		for (const reason of GRANT_REVOCATION_REASONS) {
			const text = messageText(DEFAULT_REVOCATION_REASON_LABELS[reason], DEFAULT_VOCABULARY);
			expect(text.length, reason).toBeLessThanOrEqual(40);
			expect(text.endsWith('.'), reason).toBe(false);
		}
	});

	it("names the person a grant is given to in the instance's words", () => {
		expect(messageText(DEFAULT_REVOCATION_REASON_LABELS.requestedByHolder, SAMPLE_VOCABULARY)).toBe(
			'Requested by the tomp themselves',
		);
	});

	it('keeps the data custodian a reason of its own, never an owner', () => {
		const text = messageText(DEFAULT_REVOCATION_REASON_LABELS.custodianRequest, SAMPLE_VOCABULARY);

		expect(text).toBe('Requested by the data custodian');
	});
});
