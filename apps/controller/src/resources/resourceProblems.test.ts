import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { RESOURCE_PROBLEMS, resourceAlreadyExists } from './resourceProblems.js';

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
