/** API-key authentication for the /api routes (app/core/security.py). */

import { createHash, timingSafeEqual } from 'node:crypto';
import { AppError } from '../utils/errors.js';
import { pyStrip } from '../utils/pytext.js';

/** Constant-time string comparison (like `secrets.compare_digest`). */
export function constantTimeEqual(a, b) {
  // Compare fixed-length digests so neither the mismatch position nor the key length leaks.
  const x = createHash('sha256').update(String(a), 'utf8').digest();
  const y = createHash('sha256').update(String(b), 'utf8').digest();
  return timingSafeEqual(x, y);
}

const OPEN_WITHOUT_KEY_NODE_ENVS = new Set(['development', 'test']);

/**
 * Whether the API may run without API_KEY: only when NODE_ENV is explicitly "development" or
 * "test" (Vitest sets "test"). Anywhere else a missing key fails closed.
 */
export function allowMissingApiKey(nodeEnv) {
  return OPEN_WITHOUT_KEY_NODE_ENVS.has(nodeEnv);
}

/**
 * preValidation hook: runs after the body is parsed and before validation, so a missing key
 * wins over validation errors exactly like the FastAPI dependency. When API_KEY is empty/unset
 * every request is refused with 503, unless NODE_ENV is development/test (see
 * allowMissingApiKey). The key is never logged.
 */
export function requireApiKey(getSettings, options = {}) {
  // An explicit nodeEnv (even undefined, meaning "NODE_ENV unset") wins over process.env.
  const hasNodeEnv = Object.prototype.hasOwnProperty.call(options, 'nodeEnv');
  return async (request) => {
    const nodeEnv = hasNodeEnv ? options.nodeEnv : process.env.NODE_ENV;
    const expected = getSettings().api_key;
    if (expected === null || expected === undefined || !pyStrip(expected)) {
      if (allowMissingApiKey(nodeEnv)) return;
      throw new AppError('API key authentication is not configured', { code: 'AUTH_NOT_CONFIGURED', statusCode: 503 });
    }
    const provided = request.headers['x-api-key'];
    if (provided === undefined || !constantTimeEqual(provided, expected)) {
      throw new AppError('Invalid or missing API key', { code: 'UNAUTHORIZED', statusCode: 401 });
    }
  };
}
