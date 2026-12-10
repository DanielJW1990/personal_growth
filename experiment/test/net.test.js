import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTransientNetworkError, withRetry, classifyAccountError } from '../src/net.js';

test('classifies a fetch timeout as transient', () => {
  const err = new Error('The operation was aborted due to timeout');
  err.name = 'TimeoutError';
  assert.equal(isTransientNetworkError(err), true);
});

test('classifies undici "fetch failed" and DNS failures as transient', () => {
  const err = new TypeError('fetch failed');
  err.cause = { code: 'EAI_AGAIN', message: 'getaddrinfo EAI_AGAIN api.telegram.org' };
  assert.equal(isTransientNetworkError(err), true);
});

test('respects an explicit transient tag (HTTP 5xx / 429)', () => {
  const err = new Error('Telegram getUpdates: HTTP 502');
  err.transient = true;
  assert.equal(isTransientNetworkError(err), true);
});

test('a rejected request is NOT transient — it must still alert', () => {
  assert.equal(isTransientNetworkError(new Error('Telegram sendMessage failed: chat not found')), false);
  assert.equal(isTransientNetworkError(new Error('TELEGRAM_BOT_TOKEN is not set')), false);
  assert.equal(isTransientNetworkError(null), false);
});

test('withRetry retries transient failures and then succeeds', async () => {
  let calls = 0;
  const out = await withRetry(
    async () => {
      calls += 1;
      if (calls < 3) {
        const err = new Error('fetch failed');
        err.name = 'TimeoutError';
        throw err;
      }
      return 'ok';
    },
    { baseDelayMs: 1 },
  );
  assert.equal(out, 'ok');
  assert.equal(calls, 3);
});

test('withRetry does not retry a real error', async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls += 1;
        throw new Error('chat not found');
      },
      { baseDelayMs: 1 },
    ),
    /chat not found/,
  );
  assert.equal(calls, 1);
});

test('withRetry gives up after the attempt budget and rethrows', async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls += 1;
        const err = new Error('socket hang up');
        err.name = 'TimeoutError';
        throw err;
      },
      { attempts: 3, baseDelayMs: 1 },
    ),
    /socket hang up/,
  );
  assert.equal(calls, 3);
});

test('API overload / rate limit (status 429, 5xx, 529) is transient', () => {
  assert.equal(isTransientNetworkError(Object.assign(new Error('Overloaded'), { status: 529 })), true);
  assert.equal(isTransientNetworkError(Object.assign(new Error('rate limited'), { status: 429 })), true);
  assert.equal(isTransientNetworkError(Object.assign(new Error('server error'), { status: 500 })), true);
});

test('a bad request (400/401) is NOT transient — a real defect must alert', () => {
  assert.equal(isTransientNetworkError(Object.assign(new Error('invalid request'), { status: 400 })), false);
  assert.equal(isTransientNetworkError(Object.assign(new Error('bad api key'), { status: 401 })), false);
});

test('classifyAccountError spots the credit-balance failure that killed 20 runs', () => {
  const err = Object.assign(
    new Error('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'),
    { status: 400 },
  );
  assert.equal(classifyAccountError(err).kind, 'billing');
  // ...and it must NOT be mistaken for something a retry would fix.
  assert.equal(isTransientNetworkError(err), false);
});

test('classifyAccountError separates auth and permission from billing', () => {
  assert.equal(classifyAccountError(Object.assign(new Error('invalid x-api-key'), { status: 401 })).kind, 'auth');
  assert.equal(classifyAccountError(Object.assign(new Error('permission_error'), { status: 403 })).kind, 'permission');
  assert.equal(classifyAccountError(Object.assign(new Error('payment required'), { status: 402 })).kind, 'billing');
});

test('classifyAccountError ignores blips and real defects', () => {
  assert.equal(classifyAccountError(Object.assign(new Error('Overloaded'), { status: 529 })), null);
  assert.equal(classifyAccountError(new Error('Analyst returned non-JSON output: ...')), null);
  assert.equal(classifyAccountError(null), null);
});
