import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { externalIdProblem, RESOURCE_PROBLEMS, resourceAlreadyExists } from './resourceProblems.js';

suite('a registration refused for an externalId a resource holds already', () => {
	test('is the plain alreadyExists refusal, without existingExternalId, when no resource is found holding it', () => {
		const refusal = resourceAlreadyExists(undefined);

		assert.deepEqual(refusal, RESOURCE_PROBLEMS.alreadyExists);
		assert.equal(Object.hasOwn(refusal, 'existingExternalId'), false);
	});

	test('names the resource holding it by its externalId as stored, keeping the code, status, title and a detail that never holds that externalId', () => {
		const refusal = resourceAlreadyExists('ABC');

		assert.equal(refusal.existingExternalId, 'ABC');
		assert.equal(refusal.code, RESOURCE_PROBLEMS.alreadyExists.code);
		assert.equal(refusal.status, RESOURCE_PROBLEMS.alreadyExists.status);
		assert.equal(refusal.title, RESOURCE_PROBLEMS.alreadyExists.title);
		assert.equal(refusal.detail, RESOURCE_PROBLEMS.alreadyExists.detail);
		assert.equal(refusal.detail.includes('ABC'), false);
	});
});

suite("the refusals naming an externalId's rule, their details as they were written", () => {
	test('keep each detail byte for byte, built from the limits and the filter markers they name', () => {
		assert.equal(externalIdProblem('length', 128).detail, 'externalId holds from 1 to 128 characters.');
		assert.equal(externalIdProblem('length', 36).detail, 'externalId holds from 1 to 36 characters.');
		assert.equal(
			externalIdProblem('filterMarker', 128).detail,
			'externalId holds none of the filter markers *, __missing__ and set_id:.',
		);
	});
});
