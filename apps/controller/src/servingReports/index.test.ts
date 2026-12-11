import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import * as servingReports from './index.js';

suite("the serving reports' module", () => {
	test('exports at run time exactly the values its surface names', () => {
		assert.deepEqual(Object.keys(servingReports).toSorted(), [
			'SERVING_REPORT_PATH',
			'SERVING_REPORT_PROBLEMS',
			'SERVING_REPORT_STORE_FAILED',
			'SERVING_REPORT_UNEXPECTED_FAILURE',
			'createServingReportRoutes',
			'holdServingReportLock',
		]);
	});
});
