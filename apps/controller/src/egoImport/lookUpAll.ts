import type { Directory } from '../directory/index.js';
import type { ImportLookups } from './importLookups.js';
import type { AddressAnswer, DirectoryAnswers, SubjectAnswer } from './types.js';

// How many lookups a run keeps in flight at once: a small fixed pool, so a run reads the directory
// steadily without crowding out everyone else's lookups. A one-off run needs no tuning of it.
const LOOKUP_POOL_SIZE = 8;

/** What looking up every lookup a run needs came to: every answer, or why the directory gave none. */
export type LookupOutcome =
	{ answers: DirectoryAnswers; kind: 'answered' } | { kind: 'unavailable' } | { kind: 'unconfigured' };

type Answer<Value> = { kind: 'answered'; value: Value } | { kind: 'unavailable' } | { kind: 'unconfigured' };

// Runs each task, at most the pool's size at once, keeping the results in the order given.
const pooled = async <Value>(tasks: readonly (() => Promise<Value>)[]): Promise<readonly Value[]> => {
	const results: Value[] = [];
	const next = { index: 0 };
	const worker = async (): Promise<void> => {
		const index = next.index;
		next.index += 1;
		const task = tasks[index];
		if (task !== undefined) {
			results[index] = await task();
			await worker();
		}
	};
	await Promise.all(Array.from({ length: Math.min(LOOKUP_POOL_SIZE, tasks.length) }, worker));
	return results;
};

const subjectAnswerOf = async (
	directory: Pick<Directory, 'accountOf'>,
	subject: string,
): Promise<Answer<SubjectAnswer>> => {
	const reading = await directory.accountOf(subject);
	if (reading.kind === 'held') {
		return { kind: 'answered', value: { email: reading.account.email, kind: 'held' } };
	}
	return reading.kind === 'absent' ? { kind: 'answered', value: { kind: 'absent' } } : { kind: reading.kind };
};

const addressAnswerOf = async (
	directory: Pick<Directory, 'resolveAddress'>,
	address: string,
): Promise<Answer<AddressAnswer>> => {
	const resolution = await directory.resolveAddress(address);
	return resolution.kind === 'unavailable' || resolution.kind === 'unconfigured'
		? { kind: resolution.kind }
		: { kind: 'answered', value: resolution };
};

/**
 * Asks the directory every lookup a run needs, keeping at most a small fixed number in flight at once:
 * every subject first, then every address, so a subject the directory cannot answer is never sought
 * by address instead. A directory that is not configured answers nothing, and one that cannot answer
 * any one lookup leaves the run without answers, so the run writes nothing.
 *
 * @param directory the directory.
 * @param lookups the subjects and addresses to look up.
 */
export const lookUpAll = async (
	directory: Pick<Directory, 'accountOf' | 'resolveAddress'>,
	{ addresses, subjects }: ImportLookups,
): Promise<LookupOutcome> => {
	const subjectAnswers = await pooled(subjects.map((subject) => () => subjectAnswerOf(directory, subject)));
	const subjectFailure = subjectAnswers.find(({ kind }) => kind !== 'answered');
	if (subjectFailure !== undefined && subjectFailure.kind !== 'answered') {
		return { kind: subjectFailure.kind };
	}
	const addressAnswers = await pooled(addresses.map((address) => () => addressAnswerOf(directory, address)));
	const every = [...subjectAnswers, ...addressAnswers];
	if (every.some(({ kind }) => kind === 'unconfigured')) {
		return { kind: 'unconfigured' };
	}
	if (every.some(({ kind }) => kind === 'unavailable')) {
		return { kind: 'unavailable' };
	}
	const valueOf = <Value>(answer: Answer<Value>): Value => {
		if (answer.kind === 'answered') {
			return answer.value;
		}
		throw new Error('every lookup was answered');
	};
	return {
		answers: {
			addresses: new Map(
				addresses.map((address, index) => [address, valueOf(addressAnswers[index] ?? { kind: 'unavailable' })]),
			),
			subjects: new Map(
				subjects.map((subject, index) => [subject, valueOf(subjectAnswers[index] ?? { kind: 'unavailable' })]),
			),
		},
		kind: 'answered',
	};
};
