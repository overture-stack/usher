import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import * as egoImport from './index.js';

suite("the EGO import's module", () => {
	test('exports at run time exactly the values its surface names', () => {
		assert.deepEqual(Object.keys(egoImport).toSorted(), [
			'IMPORT_BODY_LIMIT_BYTES',
			'createImportRoute',
			'importLookups',
			'planImport',
			'readImportConfiguration',
		]);
	});
});
