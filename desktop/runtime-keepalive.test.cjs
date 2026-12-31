'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  DEFAULT_INTERVAL_MS,
  DEFAULT_TIMEOUT_MS,
  createRuntimeKeepalive,
  resolveKeepaliveIntervalMs,
} = require('./runtime-keepalive.cjs');

function fakeTimers() {
  let nextId = 1;
  const pending = new Map();
  const cleared = [];
  return {
    pending,
    cleared,
    setTimer(callback, delay) {
      const id = nextId++;
      const entry = { id, callback, delay, unrefed: false, unref() { this.unrefed = true; } };
      pending.set(id, entry);
      return entry;
    },
    clearTimer(entry) {
      cleared.push(entry.id);
      pending.delete(entry.id);
    },
    fire(entry) {
      pending.delete(entry.id);
      entry.callback();
    },
  };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

test('starts only on start(), schedules the configured interval and unrefs the timer', async () => {
  const timers = fakeTimers();
  let calls = 0;
  const logs = [];
  const keepalive = createRuntimeKeepalive({
    intervalMs: 1234,
    runKeepalive: async () => {
      calls += 1;
      return { ok: true };
    },
    log: (...parts) => logs.push(parts.join(' ')),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  assert.equal(timers.pending.size, 0);
  keepalive.start();
  assert.equal(timers.pending.size, 1);
  const [entry] = [...timers.pending.values()];
  assert.equal(entry.delay, 1234);
  assert.equal(entry.unrefed, true);
  assert.equal(calls, 0);

  timers.fire(entry);
  await settle();
  assert.equal(calls, 1);
  assert.equal(keepalive.state().successes, 1);
  assert.ok(logs.includes('runtime keepalive ok'));
  assert.equal(timers.pending.size, 1);
  const [next] = [...timers.pending.values()];
  assert.equal(next.delay, 1234);
  assert.equal(next.unrefed, true);
});

test('does not run keepalive after quit begins and stop clears the timer', async () => {
  const timers = fakeTimers();
  let quitting = false;
  let calls = 0;
  const logs = [];
  const keepalive = createRuntimeKeepalive({
    intervalMs: 500,
    runKeepalive: async () => {
      calls += 1;
      return { ok: true };
    },
    isQuitting: () => quitting,
    log: (...parts) => logs.push(parts.join(' ')),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  keepalive.start();
  const [entry] = [...timers.pending.values()];
  quitting = true;
  timers.fire(entry);
  await settle();
  assert.equal(calls, 0);
  assert.equal(logs.length, 0);
  assert.equal(timers.pending.size, 0);

  quitting = false;
  keepalive.stop();
  assert.equal(timers.pending.size, 0);
  const result = await keepalive.tick();
  assert.equal(result, null);
  assert.equal(calls, 0);
});

test('treats a timed-out keepalive as failure and rate-limits repeated failure logs', async () => {
  const timers = fakeTimers();
  const logs = [];
  let currentTime = 1000;
  const keepalive = createRuntimeKeepalive({
    intervalMs: 5000,
    timeoutMs: 25,
    failureLogIntervalMs: 1000,
    runKeepalive: () => new Promise(() => {}),
    now: () => currentTime,
    log: (...parts) => logs.push(parts.join(' ')),
    setTimer: (callback, delay) => setTimeout(callback, delay),
    clearTimer: (timer) => clearTimeout(timer),
  });
  const first = await keepalive.tick();
  assert.equal(first.ok, false);
  assert.match(first.error, /timed out/);
  const failureLogsAfterFirst = logs.filter((line) => line.startsWith('runtime keepalive failed'));
  assert.equal(failureLogsAfterFirst.length, 1);

  currentTime += 200;
  const second = await keepalive.tick();
  assert.equal(second.ok, false);
  assert.equal(logs.filter((line) => line.startsWith('runtime keepalive failed')).length, 1);

  currentTime += 1200;
  await keepalive.tick();
  assert.equal(logs.filter((line) => line.startsWith('runtime keepalive failed')).length, 2);
  assert.equal(keepalive.state().failures, 3);
  assert.equal(timers.pending.size, 0);
});

test('never throws on rejection and logs the first failure', async () => {
  const logs = [];
  const keepalive = createRuntimeKeepalive({
    runKeepalive: async () => {
      throw new Error('manager unavailable');
    },
    log: (...parts) => logs.push(parts.join(' ')),
    setTimer: (callback) => setTimeout(callback, 1000),
    clearTimer: (timer) => clearTimeout(timer),
  });
  const result = await keepalive.tick();
  assert.equal(result.ok, false);
  assert.equal(result.error, 'manager unavailable');
  assert.equal(keepalive.state().failures, 1);
  assert.equal(logs.filter((line) => line.startsWith('runtime keepalive failed')).length, 1);
});

test('stop suppresses completion logging and scheduling, and tick dedupes in-flight calls', async () => {
  const timers = fakeTimers();
  let resolveCall = null;
  let calls = 0;
  const logs = [];
  const keepalive = createRuntimeKeepalive({
    intervalMs: 500,
    runKeepalive: () => {
      calls += 1;
      return new Promise((resolve) => { resolveCall = resolve; });
    },
    log: (...parts) => logs.push(parts.join(' ')),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  keepalive.start();
  const first = keepalive.tick();
  const second = keepalive.tick();
  await settle();
  assert.equal(calls, 1);
  keepalive.stop();
  resolveCall({ ok: true });
  const [result, secondResult] = await Promise.all([first, second]);
  assert.equal(result.ok, true);
  assert.equal(secondResult.ok, true);
  assert.equal(logs.length, 0);
  assert.equal(keepalive.state().successes, 0);
  assert.equal(timers.pending.size, 0);
});

test('defaults are five minutes and ten seconds', () => {
  assert.equal(DEFAULT_INTERVAL_MS, 5 * 60 * 1000);
  assert.equal(DEFAULT_TIMEOUT_MS, 10 * 1000);
});

test('keepalive interval env override accepts positive integer ms and falls back to 5 minutes', () => {
  assert.equal(resolveKeepaliveIntervalMs({}), 5 * 60 * 1000);
  assert.equal(resolveKeepaliveIntervalMs({ ICODE_RUNTIME_KEEPALIVE_INTERVAL_MS: '' }), 5 * 60 * 1000);
  assert.equal(resolveKeepaliveIntervalMs({ ICODE_RUNTIME_KEEPALIVE_INTERVAL_MS: '30000' }), 30000);
  assert.equal(resolveKeepaliveIntervalMs({ ICODE_RUNTIME_KEEPALIVE_INTERVAL_MS: ' 45000 ' }), 45000);
  for (const invalid of ['0', '-5', '12.5', 'abc', '30s', 'NaN', '9007199254740992']) {
    assert.equal(
      resolveKeepaliveIntervalMs({ ICODE_RUNTIME_KEEPALIVE_INTERVAL_MS: invalid }),
      5 * 60 * 1000,
      invalid,
    );
  }
});
