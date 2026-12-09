import { type InputReading, unreadableBody } from '../managementApi/index.js';
import { descriptionProblem } from './resourceDetailRules.js';
import { resourceDetailNameRuleBroken } from './resourceDetailName.js';
import { resourceDetailNameProblem } from './resourceProblems.js';
import type { ResourceDetailDefinition } from './types.js';

const refusedReading = (rule: string): InputReading<never> => ({
	kind: 'refused',
	problem: unreadableBody(rule),
});

/**
 * Reads a resource detail's definition from its body, `name` and `description` alone. A body is first read by its
 * shape alone, refused 400: a member other than those two; `name` missing; `name` as anything but a string; or
 * `description` as anything but a string, `null` included. Its rules are then judged in turn, each refused 422: the
 * name's form, `resourceDetailNameLength` before `resourceDetailNameCharacters`, as {@link resourceDetailNameRuleBroken}
 * judges it; and a description longer than 4096 characters once normalized to NFC, `descriptionTooLong`, as a
 * resource's is. The name and the description are read exactly as sent, a description left out as none.
 *
 * @param body the body's object, or none for a request sending none.
 */
export const readResourceDetailDefinition = (
	body: Readonly<Record<string, unknown>> | undefined,
): InputReading<ResourceDetailDefinition> => {
	const { description, name, ...others } = body ?? {};
	if (Object.keys(others).length > 0) {
		return refusedReading('holds a member this operation does not take: it takes name and description alone');
	}
	if (name === undefined) {
		return refusedReading('lacks the member name');
	}
	if (typeof name !== 'string') {
		return refusedReading('holds name as something other than a string');
	}
	if (description !== undefined && typeof description !== 'string') {
		return refusedReading('holds description as something other than a string');
	}
	const broken = resourceDetailNameRuleBroken(name);
	if (broken !== undefined) {
		return { kind: 'refused', problem: resourceDetailNameProblem(broken) };
	}
	const tooLong = description === undefined ? undefined : descriptionProblem(description);
	return tooLong === undefined
		? { input: { description: description ?? null, name }, kind: 'read' }
		: { kind: 'refused', problem: tooLong };
};
