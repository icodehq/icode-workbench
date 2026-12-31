'use strict';

/**
 * Proxy recovery guard for the embedded local API.
 *
 * Reacts only to connection-class upstream errors (connection refused/reset,
 * broken pipe) by relaunching the detached runtime once (single-flight, bounded
 * timeout, cooldown after failure), refreshing the endpoint and retrying the
 * request at most once when the method/error pair is safe. HTTP responses and
 * non-connection errors pass through untouched.
 */

const CONNECTION_ERROR_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ECONNABORTED']);
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD']);

const RUNTIME_UNAVAILABLE_CODE = 'runtime_unavailable';
const RUNTIME_UNAVAILABLE_MESSAGE = 'The local runtime is restarting. Please retry in a moment.';
const DEFAULT_RETRY_AFTER_SECONDS = 2;
const DEFAULT_LAUNCH_TIMEOUT_MS = 8000;
const DEFAULT_COOLDOWN_MS = 10000;
const DEFAULT_MAX_WAITERS = 128;
const LOG_WINDOW_MS = 1000;

function errorCode(error) {
  return error && typeof error === 'object' && typeof error.code === 'string' ? error.code : '';
}

function isConnectionError(error) {
  return CONNECTION_ERROR_CODES.has(errorCode(error));
}

// ECONNREFUSED proves the connection was never established, so retrying any
// method once is safe. ECONNRESET/EPIPE/ECONNABORTED mean the request may have
// reached the API: only idempotent GET/HEAD may be retried.
function canRetryConnectionError(method, error) {
  if (!isConnectionError(error)) return false;
  if (errorCode(error) === 'ECONNREFUSED') return true;
  return IDEMPOTENT_METHODS.has(String(method || '').toUpperCase());
}

function responseHeadersFromNode(headers) {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) result.append(name, item);
    } else {
      result.set(name, value);
    }
  }
  return result;
}

function runtimeUnavailableBody(message = RUNTIME_UNAVAILABLE_MESSAGE) {
  return {
    error: {
      code: RUNTIME_UNAVAILABLE_CODE,
      message,
    },
  };
}

function runtimeUnavailableResponse(
  retryAfterSeconds = DEFAULT_RETRY_AFTER_SECONDS,
  message = RUNTIME_UNAVAILABLE_MESSAGE,
) {
  return new Response(JSON.stringify(runtimeUnavailableBody(message)), {
    status: 503,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'retry-after': String(retryAfterSeconds),
    },
  });
}

function createRuntimeGuard(options = {}) {
  const launch = options.launch;
  const cancelLaunch = options.cancelLaunch ?? null;
  const refreshEndpoint = options.refreshEndpoint ?? (() => {});
  const isQuitting = options.isQuitting ?? (() => false);
  const isDesiredStopped = options.isDesiredStopped ?? (() => false);
  const onRecovered = options.onRecovered ?? null;
  const log = options.log ?? (() => {});
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const launchTimeoutMs = options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const maxWaiters = options.maxWaiters ?? DEFAULT_MAX_WAITERS;
  const retryAfterSeconds = options.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS;

  if (typeof launch !== 'function') {
    throw new Error('createRuntimeGuard requires launch');
  }

  let recovery = null;
  let cooldownUntil = 0;
  let waiters = 0;
  let launchAttempts = 0;
  let failures = 0;
  let successes = 0;
  const lastLogAt = new Map();

  function logLimited(key, ...parts) {
    const current = now();
    const previous = lastLogAt.get(key);
    if (previous !== undefined && current - previous < LOG_WINDOW_MS) return;
    lastLogAt.set(key, current);
    log(...parts);
  }

  function unavailable(reason, error) {
    logLimited(`unavailable:${reason}`, 'api proxy unavailable', reason, errorCode(error));
    return {
      response: runtimeUnavailableResponse(retryAfterSeconds),
      unavailable: true,
      reason,
      retryAfterSeconds,
    };
  }

  async function runRecovery() {
    launchAttempts += 1;
    log('runtime recovery starting', { timeoutMs: launchTimeoutMs });
    let timer = null;
    let timedOut = false;
    const timeout = new Promise((resolve) => {
      timer = setTimer(() => {
        timedOut = true;
        try {
          if (typeof cancelLaunch === 'function') cancelLaunch();
        } catch {
          // Best effort: the launch promise is already bounded by its own timer.
        }
        resolve({ ok: false, timedOut: true, error: 'launch timed out' });
      }, launchTimeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    let result;
    try {
      result = await Promise.race([
        Promise.resolve()
          .then(() => launch({ timeoutMs: launchTimeoutMs }))
          .then((value) => {
            if (value && value.ok === false) {
              return {
                ok: false,
                timedOut: value.timedOut === true,
                error: value.error || 'runtime launch failed',
              };
            }
            return { ok: true };
          })
          .catch((error) => ({
            ok: false,
            error: error instanceof Error && error.message ? error.message : String(error),
          })),
        timeout,
      ]);
    } finally {
      if (timer !== null) clearTimer(timer);
    }
    if (timedOut) result = { ok: false, timedOut: true, error: 'launch timed out' };
    if (result.ok) {
      try {
        await refreshEndpoint();
        cooldownUntil = 0;
      } catch (error) {
        result = {
          ok: false,
          error: `endpoint refresh failed: ${error instanceof Error && error.message ? error.message : String(error)}`,
        };
      }
    }
    if (!result.ok) {
      cooldownUntil = now() + cooldownMs;
      failures += 1;
      log('runtime recovery failed', {
        error: result.error,
        timedOut: result.timedOut === true,
        cooldownMs,
      });
      return result;
    }
    successes += 1;
    log('runtime recovery succeeded');
    if (typeof onRecovered === 'function') {
      try {
        await onRecovered();
      } catch (error) {
        log('runtime recovery hook failed', error instanceof Error ? error.message : String(error));
      }
    }
    return result;
  }

  function ensureRecovery() {
    if (recovery !== null) return recovery;
    if (now() < cooldownUntil) return Promise.resolve({ ok: false, cooldown: true });
    const pending = runRecovery();
    recovery = pending;
    pending.then(
      () => {
        if (recovery === pending) recovery = null;
      },
      () => {
        if (recovery === pending) recovery = null;
      },
    );
    return pending;
  }

  async function handleConnectionFailure(method, error, attempt) {
    logLimited('connection', 'api proxy connection failed', { method, code: errorCode(error) });
    if (isQuitting()) return unavailable('quitting', error);
    if (isDesiredStopped()) return unavailable('desired_stopped', error);
    const retryable = canRetryConnectionError(method, error);
    const recoveryPromise = ensureRecovery();
    if (!retryable) {
      // The request may have reached the API; recover the runtime for later
      // requests but never replay this one.
      void recoveryPromise;
      return unavailable('not_retryable', error);
    }
    if (waiters >= maxWaiters) return unavailable('busy', error);
    waiters += 1;
    let recovered;
    try {
      recovered = await recoveryPromise;
    } finally {
      waiters -= 1;
    }
    if (isQuitting()) return unavailable('quitting', error);
    if (!recovered.ok) {
      return unavailable(
        recovered.cooldown ? 'cooldown' : recovered.timedOut ? 'launch_timeout' : 'launch_failed',
        error,
      );
    }
    try {
      const response = await attempt();
      logLimited('recovered', 'api proxy retried after recovery', { method });
      return { response, error: null, recovered: true };
    } catch (retryError) {
      cooldownUntil = now() + cooldownMs;
      logLimited('retry_failed', 'api proxy retry failed', {
        method,
        code: errorCode(retryError),
      });
      return unavailable('retry_failed', retryError);
    }
  }

  async function execute(method, attempt) {
    const normalized = String(method || 'GET').toUpperCase();
    try {
      const response = await attempt();
      return { response, error: null };
    } catch (error) {
      if (!isConnectionError(error)) {
        return { response: null, error, connectionError: false };
      }
      return handleConnectionFailure(normalized, error, attempt);
    }
  }

  function state() {
    return {
      recoveryInProgress: recovery !== null,
      cooldownRemainingMs: Math.max(0, cooldownUntil - now()),
      waiters,
      launchAttempts,
      failures,
      successes,
    };
  }

  return { execute, recover: ensureRecovery, state };
}

module.exports = {
  CONNECTION_ERROR_CODES,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_LAUNCH_TIMEOUT_MS,
  DEFAULT_MAX_WAITERS,
  DEFAULT_RETRY_AFTER_SECONDS,
  RUNTIME_UNAVAILABLE_CODE,
  RUNTIME_UNAVAILABLE_MESSAGE,
  canRetryConnectionError,
  createRuntimeGuard,
  isConnectionError,
  responseHeadersFromNode,
  runtimeUnavailableBody,
  runtimeUnavailableResponse,
};
