'use strict';

/**
 * Periodic runtime keepalive for the desktop shell.
 *
 * While the app is open in embedded mode, the detached runtime manager would
 * idle-stop 30 minutes after the last control-plane call and leave the open
 * window talking to a dead API. This scheduler sends a lightweight keepalive
 * control call on an interval, stops on quit, and never runs blocking work on
 * the Electron main thread.
 */

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 10 * 1000;
const DEFAULT_FAILURE_LOG_INTERVAL_MS = 5 * 60 * 1000;

// Test/dev override for the keepalive interval. Unset, non-integer or
// non-positive values keep the production default of 5 minutes.
function resolveKeepaliveIntervalMs(env = process.env) {
  const raw = env && typeof env.ICODE_RUNTIME_KEEPALIVE_INTERVAL_MS === 'string'
    ? env.ICODE_RUNTIME_KEEPALIVE_INTERVAL_MS.trim()
    : '';
  if (!/^\d+$/.test(raw)) return DEFAULT_INTERVAL_MS;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) return DEFAULT_INTERVAL_MS;
  return value;
}

function createRuntimeKeepalive(options = {}) {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const failureLogIntervalMs = options.failureLogIntervalMs ?? DEFAULT_FAILURE_LOG_INTERVAL_MS;
  const runKeepalive = options.runKeepalive;
  const isQuitting = options.isQuitting ?? (() => false);
  const log = options.log ?? (() => {});
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const onTick = options.onTick ?? null;

  if (typeof runKeepalive !== 'function') {
    throw new Error('createRuntimeKeepalive requires runKeepalive');
  }

  let started = false;
  let stopped = false;
  let timer = null;
  let inFlight = null;
  let lastFailureLogAt = -Infinity;
  let successes = 0;
  let failures = 0;
  let lastError = '';
  let lastSuccessAt = 0;

  function schedule() {
    if (!started || stopped || isQuitting()) return;
    timer = setTimer(() => {
      timer = null;
      void tick();
    }, intervalMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function clearPendingTimer() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  }

  async function tick() {
    if (stopped || isQuitting()) return null;
    if (inFlight !== null) return inFlight;
    inFlight = (async () => {
      let timeoutTimer = null;
      let result;
      try {
        result = await Promise.race([
          Promise.resolve().then(() => runKeepalive()),
          new Promise((resolve) => {
            timeoutTimer = setTimer(() => resolve({ ok: false, error: 'keepalive timed out' }), timeoutMs);
            if (timeoutTimer && typeof timeoutTimer.unref === 'function') timeoutTimer.unref();
          }),
        ]);
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : String(error) };
      } finally {
        if (timeoutTimer !== null) clearTimer(timeoutTimer);
      }
      if (stopped || isQuitting()) return result;
      if (result && result.ok) {
        successes += 1;
        lastSuccessAt = now();
        lastError = '';
        log('runtime keepalive ok');
      } else {
        failures += 1;
        const message = result && typeof result.error === 'string' && result.error !== ''
          ? result.error
          : 'keepalive failed';
        lastError = message;
        if (now() - lastFailureLogAt >= failureLogIntervalMs) {
          lastFailureLogAt = now();
          log('runtime keepalive failed', message);
        }
      }
      if (typeof onTick === 'function') onTick(result);
      return result;
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
      schedule();
    }
  }

  function start() {
    if (started || stopped) return;
    started = true;
    schedule();
  }

  function stop() {
    stopped = true;
    started = false;
    clearPendingTimer();
  }

  function state() {
    return {
      started,
      stopped,
      inFlight: inFlight !== null,
      successes,
      failures,
      lastError,
      lastSuccessAt,
    };
  }

  return { start, stop, tick, state };
}

module.exports = {
  DEFAULT_INTERVAL_MS,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_FAILURE_LOG_INTERVAL_MS,
  createRuntimeKeepalive,
  resolveKeepaliveIntervalMs,
};
