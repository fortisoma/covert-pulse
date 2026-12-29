import { buildAuthorizedMeridianCommand } from './meridian-authorized-command.mjs';

// No transport, retries, or persistence: MERIDIAN's canonical protocol is unverified.
export async function dispatchMeridianCommand({ principal, payload, authorize, transport }) {
  if (typeof transport !== 'function') throw new TypeError('transport required');
  const command = await buildAuthorizedMeridianCommand({ principal, payload, authorize });
  const result = await transport(command);
  if (!result || typeof result !== 'object' || typeof result.receiptId !== 'string' || !result.receiptId.trim()) {
    throw new Error('MERIDIAN_INVALID_RECEIPT');
  }
  return Object.freeze({ receiptId: result.receiptId });
}
