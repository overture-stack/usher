import { ControllerError } from '../failures/index.js';

/**
 * Thrown by an operation that found the Controller's own work inconsistent, such as a step
 * receiving less data than an earlier step guaranteed: a defect in the Controller, not in the store
 * or the request. Its route answers 500 `internalError`, records the operation's event `failed`,
 * and writes the failure line; a change it interrupts rolls back whole.
 */
export class OperationDefect extends ControllerError {
	override readonly name: string = 'OperationDefect';
}
