import type { Actor, JsonValue } from '../eventLog/index.js';
import type { Problem } from '../http/index.js';
import type { InputReading, OperationOutcome, Principal } from '../managementApi/index.js';

// A refusal reached inside a change's transaction, thrown so the transaction rolls back and nothing
// of the change is written, including any person record the change first created.
class RefusedWithin extends Error {
	readonly problem: Problem;

	constructor(problem: Problem) {
		super(problem.code);
		this.problem = problem;
	}
}

/**
 * Refuses a change from inside its transaction, rolling it back whole; {@link changeOutcome} answers
 * the refusal.
 *
 * @param problem the refusal.
 */
export const refuseWithin = (problem: Problem): never => {
	throw new RefusedWithin(problem);
};

/**
 * An operation's refusal.
 *
 * @param problem the refusal.
 */
export const refused = (problem: Problem): OperationOutcome => ({
	kind: 'refused',
	problem,
});

/**
 * An operation's answer, which a client may cache.
 *
 * @param status the status.
 * @param body the body, none for an answer carrying none.
 */
export const answered = (status: number, body: JsonValue | undefined): OperationOutcome => ({
	body,
	forbidsStoring: false,
	kind: 'answered',
	status,
});

/**
 * A change's outcome: what it answered once committed, or the refusal it reached through
 * {@link refuseWithin}, nothing of it written. Any other failure is rethrown as a store failure.
 *
 * @param change the change, run in its transaction.
 */
export const changeOutcome = (change: Promise<OperationOutcome>): Promise<OperationOutcome> =>
	change.catch((failure: unknown) => {
		if (failure instanceof RefusedWithin) {
			return refused(failure.problem);
		}
		throw failure;
	});

/**
 * The actor a principal's change records.
 *
 * @param principal the principal.
 */
export const actorOf = ({ subject, type }: Principal): Actor => ({
	id: subject,
	type,
});

/** Reads the body of an operation that takes no input. */
export const noInput = (): InputReading<undefined> => ({
	input: undefined,
	kind: 'read',
});
