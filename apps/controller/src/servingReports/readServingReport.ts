import type { Problem } from '../http/index.js';
import { readJsonBody, readTextMembers, unreadableBody } from '../managementApi/index.js';
import { SERVING_REPORT_PROBLEMS } from './servingReportProblems.js';
import { codeRuleBroken, detailRuleBroken } from './servingReportRules.js';
import type { ServingReportBody } from './types.js';

/** What reading a serving report's body gave: the report, or the refusal it earned. */
export type ServingReportReading = { kind: 'read'; report: ServingReportBody } | { kind: 'refused'; problem: Problem };

const refused = (problem: Problem): ServingReportReading => ({ kind: 'refused', problem });

/**
 * Reads a serving report's body as the Management API reads a body: one JSON object in
 * `application/json` and UTF-8, naming no member twice and none `__proto__`, refused 400 when absent,
 * when it holds a member other than `code` and `detail`, lacks `code`, or holds either as other than
 * a string, and 415 for another media type. Its text then keeps the report's rules: a code or a
 * detail breaking one is refused 422, the code judged first, naming the rule and never the value.
 *
 * @param bytes the body as received, or none.
 * @param contentType the request's `content-type`.
 */
export const readServingReport = (
	bytes: Uint8Array | undefined,
	contentType: string | undefined,
): ServingReportReading => {
	const body = readJsonBody(bytes, contentType);
	if (body.kind === 'refused') {
		return refused(body.problem);
	}
	if (body.kind === 'absent') {
		return refused(unreadableBody('is required by this operation'));
	}
	const members = readTextMembers(body.value, { code: { required: true }, detail: { required: false } });
	if (members.kind === 'refused') {
		return refused(members.problem);
	}
	const { code = '', detail } = members.members;
	if (codeRuleBroken(code) !== undefined) {
		return refused(SERVING_REPORT_PROBLEMS.servingReportCode);
	}
	if (detail !== undefined && detailRuleBroken(detail) !== undefined) {
		return refused(SERVING_REPORT_PROBLEMS.servingReportDetail);
	}
	return { kind: 'read', report: { code, detail: detail ?? null } };
};
