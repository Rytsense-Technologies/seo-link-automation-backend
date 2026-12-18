import { describe, expect, it } from 'vitest';
import { allowMissingApiKey, constantTimeEqual, requireApiKey } from '../../src/plugins/auth.js';

const hook = (apiKey, nodeEnv) => requireApiKey(() => ({ api_key: apiKey }), { nodeEnv });
const request = (headers = {}) => ({ headers });

describe('API key auth', () => {
  it('compares keys in constant time', () => {
    expect(constantTimeEqual('secret', 'secret')).toBe(true);
    expect(constantTimeEqual('secret', 'secreT')).toBe(false);
    expect(constantTimeEqual('secret', 'secret-longer')).toBe(false);
  });

  it('only development/test NODE_ENV may run without a key', () => {
    expect(allowMissingApiKey('development')).toBe(true);
    expect(allowMissingApiKey('test')).toBe(true);
    expect(allowMissingApiKey('production')).toBe(false);
    expect(allowMissingApiKey(undefined)).toBe(false);
  });

  it('fails closed with 503 when API_KEY is unset outside development/test', async () => {
    for (const key of [null, undefined, '', '   ']) {
      await expect(hook(key, 'production')(request())).rejects.toMatchObject({ statusCode: 503 });
      await expect(hook(key, undefined)(request({ 'x-api-key': 'anything' }))).rejects.toMatchObject({ statusCode: 503 });
    }
  });

  it('allows requests without a key in development/test when API_KEY is unset', async () => {
    await expect(hook(null, 'test')(request())).resolves.toBeUndefined();
    await expect(hook('', 'development')(request())).resolves.toBeUndefined();
  });

  it('enforces a configured key in every environment', async () => {
    for (const env of ['production', 'test']) {
      await expect(hook('secret', env)(request())).rejects.toMatchObject({ statusCode: 401 });
      await expect(hook('secret', env)(request({ 'x-api-key': 'wrong' }))).rejects.toMatchObject({ statusCode: 401 });
      await expect(hook('secret', env)(request({ 'x-api-key': 'secret' }))).resolves.toBeUndefined();
    }
  });
});
