import type { AddressResolution } from './types.js';

/**
 * Whether an address resolved to no single account, held by none or by several.
 *
 * @param resolution what the address resolved to.
 */
export const heldByNoSingleAccount = (
	resolution: AddressResolution,
): resolution is { kind: 'none' } | { kind: 'several' } => resolution.kind === 'none' || resolution.kind === 'several';
