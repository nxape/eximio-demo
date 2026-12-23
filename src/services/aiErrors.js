import { APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk';
export const TIMEOUT_MESSAGE_RE = /timed?\s*out|timeout|ETIMEDOUT|ESOCKETTIMEDOUT|SIGTERM|Command failed/i;
export function isAiTimeoutError(e) {
  if (!e) return false;
  if (e instanceof APIConnectionTimeoutError) return true;
  if (e.name === 'APIConnectionTimeoutError') return true;
  if (e.signal === 'SIGTERM') return true;
  return TIMEOUT_MESSAGE_RE.test(String(e.message ?? ''));
}
export function isAiProviderError(e) {
  return (
    !!e &&
    (e instanceof APIError ||
      (typeof e.name === 'string' && /^(API|Anthropic)\w*Error$/.test(e.name) && 'status' in e && 'headers' in e))
  );
}
