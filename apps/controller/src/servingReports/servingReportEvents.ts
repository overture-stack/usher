import type { AuditEvent } from '../eventLog/index.js';

/**
 * The `resource.servingReport` recording an application setting or replacing its report on a resource
 * it serves, at warning: the resource by its externalId, the code, and the address of the request. The
 * application is the event's actor. The detail is never recorded.
 *
 * @param report who reported what, on which resource, and from where.
 */
export const servingReportedEvent = ({
	code,
	externalId,
	sourceIp,
}: {
	code: string;
	externalId: string;
	sourceIp: string;
}): AuditEvent => ({
	data: {
		change: 'reported',
		code,
		resourceId: externalId,
		result: 'succeeded',
		sourceIp,
	},
	severity: 'warning',
	type: 'resource.servingReport',
});

/**
 * The `resource.servingReport` recording an application clearing a report it held, at info: the
 * resource by its externalId, the code the cleared report held, and the address of the request. The
 * application is the event's actor.
 *
 * @param report who cleared what, on which resource, and from where.
 */
export const servingReportClearedEvent = ({
	code,
	externalId,
	sourceIp,
}: {
	code: string;
	externalId: string;
	sourceIp: string;
}): AuditEvent => ({
	data: {
		change: 'cleared',
		code,
		resourceId: externalId,
		result: 'succeeded',
		sourceIp,
	},
	severity: 'info',
	type: 'resource.servingReport',
});
