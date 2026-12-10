// Shared network-failure policy for the two outbound dependencies (Telegram,
// market data). Those calls fail for reasons that have nothing to do with this
// program: a DNS hiccup, a dropped socket, an API having a bad minute. Such
// failures are TRANSIENT — worth retrying, and never worth failing a scheduled
// run over, because the ledger is untouched and the next run catches up.
// Everything else (a bad token, a rejected request, a malformed reply) is a
// real error the operator must see.

/** True for failures caused by the network rather than by our request. */
/**
 * An account-level fault that stops the analyst until a human fixes a setting:
 * no credit, a bad or revoked key, a permission problem. Distinct from a
 * transient blip (retrying never helps) and from a code defect (there is
 * nothing to fix in the repo). These run silently for weeks if the only signal
 * is a failure email, so the caller reports them where the user actually looks.
 *
 * @returns {null | {kind: 'billing'|'auth'|'permission', message: string}}
 */
export function classifyAccountError(err) {
  if (!err) return null;
  const message = String(err.message ?? err.error?.error?.message ?? '');
  const status = err.status;
  if (/credit balance is too low|billing|insufficient[_ ]quota|payment required/i.test(message) || status === 402) {
    return { kind: 'billing', message };
  }
  if (status === 401 || /invalid x-api-key|authentication_error|invalid api key/i.test(message)) {
    return { kind: 'auth', message };
  }
  if (status === 403 || /permission_error|not allowed to access/i.test(message)) {
    return { kind: 'permission', message };
  }
  return null;
}

export function isTransientNetworkError(err) {
  if (!err) return false;
  if (err.transient) return true; // explicitly tagged by a caller (e.g. HTTP 5xx)
  // SDK errors carry an HTTP status: rate limits and server-side faults
  // (including 529 "overloaded") are a bad minute, not a bad request. A 4xx
  // other than 429 is our fault and must surface.
  if (err.status === 429 || (typeof err.status === 'number' && err.status >= 500)) return true;
  const name = err.name ?? '';
  if (name === 'TimeoutError' || name === 'AbortError' || name === 'APIConnectionError') return true;
  // undici reports DNS/connection failures as `TypeError: fetch failed`, with
  // the real reason on `cause`.
  const text = `${err.message ?? ''} ${err.cause?.message ?? ''} ${err.cause?.code ?? ''}`;
  return /fetch failed|network|socket|timeout|overloaded|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR/i.test(text);
}

/**
 * Run `fn`, retrying only transient failures with exponential backoff.
 * A non-transient error is thrown immediately — retrying a rejected request
 * just wastes time and hides the real problem.
 */
export async function withRetry(fn, { attempts = 3, baseDelayMs = 2000, label = 'request' } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientNetworkError(err) || i === attempts - 1) break;
      const delay = baseDelayMs * 2 ** i;
      console.warn(`${label}: transient failure (${err.message}) — retrying in ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}
