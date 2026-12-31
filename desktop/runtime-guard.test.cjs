'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  DEFAULT_COOLDOWN_MS,
  DEFAULT_LAUNCH_TIMEOUT_MS,
  RUNTIME_UNAVAILABLE_CODE,
  canRetryConnectionError,
  createRuntimeGuard,
  isConnectionError,
  responseHeadersFromNode,
  runtimeUnavailableResponse,
} = require('./runtime-guard.cjs');

function connectionError(code, message = `connect ${code}`) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function microtasks(times = 4) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

async function waitFor(predicate, label = 'condition') {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function body(response) {
  return await response.json();
}

test('classifies connection errors and retry safety per method', () => {
  for (const code of ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ECONNABORTED']) {
    assert.equal(isConnectionError(connectionError(code)), true, code);
  }
  for (const code of ['ETIMEDOUT', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', undefined]) {
    assert.equal(isConnectionError(code === undefined ? new Error('x') : connectionError(code)), false, String(code));
  }
  assert.equal(canRetryConnectionError('POST', connectionError('ECONNREFUSED')), true);
  assert.equal(canRetryConnectionError('DELETE', connectionError('ECONNREFUSED')), true);
  assert.equal(canRetryConnectionError('GET', connectionError('ECONNRESET')), true);
  assert.equal(canRetryConnectionError('HEAD', connectionError('EPIPE')), true);
  assert.equal(canRetryConnectionError('POST', connectionError('ECONNRESET')), false);
  assert.equal(canRetryConnectionError('PATCH', connectionError('EPIPE')), false);
  assert.equal(canRetryConnectionError('GET', new Error('plain')), false);
});

test('upstream response header arrays keep every value', () => {
  const headers = responseHeadersFromNode({
    'content-type': 'application/json',
    'set-cookie': ['a=1; Path=/', 'b=2; Path=/'],
    'x-skip': undefined,
  });
  assert.equal(headers.get('content-type'), 'application/json');
  assert.deepEqual(headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
});

test('runtime unavailable response is JSON 503 with Retry-After', async () => {
  const response = runtimeUnavailableResponse();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.equal(response.headers.get('retry-after'), '2');
  const payload = await body(response);
  assert.equal(payload.error.code, RUNTIME_UNAVAILABLE_CODE);
  assert.match(payload.error.message, /local runtime/i);
});

test('single-flight recovery relaunches once for concurrent failures, refreshes endpoint and retries once', async () => {
  const launchGate = deferred();
  let launchCalls = 0;
  let refreshCalls = 0;
  let hookCalls = 0;
  let healthy = false;
  const attempts = [];
  const guard = createRuntimeGuard({
    launch: () => {
      launchCalls += 1;
      return launchGate.promise;
    },
    refreshEndpoint: () => {
      refreshCalls += 1;
      healthy = true;
    },
    onRecovered: () => {
      hookCalls += 1;
    },
  });

  function makeAttempt(id) {
    return async () => {
      attempts.push(id);
      if (!healthy) throw connectionError('ECONNREFUSED');
      return new Response(JSON.stringify({ ok: id }), { status: 200 });
    };
  }

  const pending = Array.from({ length: 25 }, (_, index) => guard.execute('GET', makeAttempt(index)));
  await waitFor(() => launchCalls === 1, 'single launch start');
  await microtasks();
  assert.equal(launchCalls, 1);
  assert.equal(refreshCalls, 0);
  assert.equal(guard.state().waiters, 25);

  launchGate.resolve({ ok: true });
  const results = await Promise.all(pending);
  assert.equal(launchCalls, 1);
  assert.equal(refreshCalls, 1);
  assert.equal(hookCalls, 1);
  for (const result of results) {
    assert.equal(result.response.status, 200);
    assert.equal(result.recovered, true);
  }
  assert.equal(attempts.length, 50);
  assert.equal(guard.state().launchAttempts, 1);
  assert.equal(guard.state().waiters, 0);
});

test('retry uses the refreshed endpoint after recovery', async () => {
  let target = { port: 1111 };
  const usedPorts = [];
  const guard = createRuntimeGuard({
    launch: async () => ({ ok: true }),
    refreshEndpoint: async () => {
      target = { port: 2222 };
    },
  });
  const attempt = async () => {
    usedPorts.push(target.port);
    if (target.port === 1111) throw connectionError('ECONNREFUSED');
    return new Response('{"ok":true}', { status: 200 });
  };
  const result = await guard.execute('GET', attempt);
  assert.equal(result.response.status, 200);
  assert.deepEqual(usedPorts, [1111, 2222]);
});

test('non-connection errors and HTTP responses pass through without recovery', async () => {
  let launchCalls = 0;
  const guard = createRuntimeGuard({
    launch: async () => {
      launchCalls += 1;
      return { ok: true };
    },
  });
  for (const error of [
    connectionError('ETIMEDOUT'),
    connectionError('ERR_TLS_CERT_ALTNAME_INVALID'),
    new Error('socket hang up'),
  ]) {
    const result = await guard.execute('GET', async () => { throw error; });
    assert.equal(result.error, error);
    assert.equal(result.response, null);
    assert.equal(result.connectionError, false);
  }
  const upstream = new Response('{"error":{"code":"upstream"}}', {
    status: 502,
    headers: { 'content-type': 'application/json' },
  });
  const passed = await guard.execute('POST', async () => upstream);
  assert.equal(passed.response, upstream);
  assert.equal(passed.error, null);
  assert.equal(launchCalls, 0);
});

test('POST ECONNRESET is not retried but still starts one recovery', async () => {
  const launchGate = deferred();
  let launchCalls = 0;
  let attempts = 0;
  const guard = createRuntimeGuard({
    launch: () => {
      launchCalls += 1;
      return launchGate.promise;
    },
  });
  const resultPromise = guard.execute('POST', async () => {
    attempts += 1;
    throw connectionError('ECONNRESET');
  });
  const result = await resultPromise;
  assert.equal(attempts, 1);
  assert.equal(launchCalls, 1);
  assert.equal(result.unavailable, true);
  assert.equal(result.reason, 'not_retryable');
  assert.equal(result.response.status, 503);
  assert.equal(result.response.headers.get('content-type'), 'application/json');
  assert.equal(result.response.headers.get('retry-after'), '2');
  const payload = await body(result.response);
  assert.equal(payload.error.code, 'runtime_unavailable');
  launchGate.resolve({ ok: true });
  await microtasks();
  assert.equal(attempts, 1);
});

test('GET ECONNRESET is retried once after recovery', async () => {
  let launchCalls = 0;
  let attempts = 0;
  let healthy = false;
  const guard = createRuntimeGuard({
    launch: async () => {
      launchCalls += 1;
      return { ok: true };
    },
    refreshEndpoint: () => {
      healthy = true;
    },
  });
  const result = await guard.execute('GET', async () => {
    attempts += 1;
    if (!healthy) throw connectionError('ECONNRESET');
    return new Response('{"ok":true}', { status: 200 });
  });
  assert.equal(launchCalls, 1);
  assert.equal(attempts, 2);
  assert.equal(result.response.status, 200);
  assert.equal(result.recovered, true);
});

test('POST ECONNREFUSED is retried once after recovery', async () => {
  let launchCalls = 0;
  let attempts = 0;
  let healthy = false;
  const guard = createRuntimeGuard({
    launch: async () => {
      launchCalls += 1;
      return { ok: true };
    },
    refreshEndpoint: () => {
      healthy = true;
    },
  });
  const result = await guard.execute('POST', async () => {
    attempts += 1;
    if (!healthy) throw connectionError('ECONNREFUSED');
    return new Response('{"ok":true}', { status: 201 });
  });
  assert.equal(launchCalls, 1);
  assert.equal(attempts, 2);
  assert.equal(result.response.status, 201);
});

test('failed launch returns JSON 503 and enforces cooldown before another launch', async () => {
  let currentTime = 1000;
  let launchCalls = 0;
  const guard = createRuntimeGuard({
    now: () => currentTime,
    cooldownMs: 10000,
    launch: async () => {
      launchCalls += 1;
      return { ok: false, error: 'runtime manager binary is missing' };
    },
  });
  const failingAttempt = async () => {
    throw connectionError('ECONNREFUSED');
  };

  const first = await guard.execute('GET', failingAttempt);
  assert.equal(launchCalls, 1);
  assert.equal(first.response.status, 503);
  assert.equal(first.reason, 'launch_failed');
  const payload = await body(first.response);
  assert.equal(payload.error.code, 'runtime_unavailable');
  assert.match(payload.error.message, /restarting|unavailable/i);

  currentTime += 2000;
  const second = await guard.execute('GET', failingAttempt);
  assert.equal(launchCalls, 1, 'cooldown suppresses launch');
  assert.equal(second.response.status, 503);
  assert.equal(second.reason, 'cooldown');

  currentTime += 9000;
  const third = await guard.execute('GET', failingAttempt);
  assert.equal(launchCalls, 2, 'cooldown elapsed triggers another launch');
  assert.equal(third.response.status, 503);
  assert.equal(guard.state().failures, 2);
});

test('timed-out launch is cancelled, returns JSON 503 and enforces cooldown', async () => {
  let currentTime = 5000;
  let cancelCalls = 0;
  let launchCalls = 0;
  const guard = createRuntimeGuard({
    now: () => currentTime,
    launchTimeoutMs: 30,
    cooldownMs: 10000,
    launch: () => {
      launchCalls += 1;
      return new Promise(() => {});
    },
    cancelLaunch: () => {
      cancelCalls += 1;
    },
  });
  const result = await guard.execute('GET', async () => {
    throw connectionError('ECONNREFUSED');
  });
  assert.equal(result.response.status, 503);
  assert.equal(result.reason, 'launch_timeout');
  assert.equal(cancelCalls, 1);
  assert.equal(launchCalls, 1);
  currentTime += 1000;
  const second = await guard.execute('GET', async () => {
    throw connectionError('ECONNREFUSED');
  });
  assert.equal(second.reason, 'cooldown');
  assert.equal(launchCalls, 1);
});

test('failed retry returns JSON 503 without a second launch or loop and sets cooldown', async () => {
  let currentTime = 1000;
  let launchCalls = 0;
  let attempts = 0;
  const guard = createRuntimeGuard({
    now: () => currentTime,
    cooldownMs: 10000,
    launch: async () => {
      launchCalls += 1;
      return { ok: true };
    },
  });
  const result = await guard.execute('GET', async () => {
    attempts += 1;
    throw connectionError('ECONNREFUSED');
  });
  assert.equal(attempts, 2);
  assert.equal(launchCalls, 1);
  assert.equal(result.response.status, 503);
  assert.equal(result.reason, 'retry_failed');
  assert.equal(result.response.headers.get('retry-after'), '2');
  const payload = await body(result.response);
  assert.equal(payload.error.code, 'runtime_unavailable');

  currentTime += 1000;
  const second = await guard.execute('GET', async () => {
    attempts += 1;
    throw connectionError('ECONNREFUSED');
  });
  assert.equal(second.reason, 'cooldown');
  assert.equal(launchCalls, 1, 'retry failure enforces cooldown');
  assert.equal(attempts, 3, 'cooldown rejects before retrying');
});

test('app quitting or desired stop skips recovery and returns JSON 503 immediately', async () => {
  for (const flag of ['quitting', 'desired']) {
    let launchCalls = 0;
    const guard = createRuntimeGuard({
      isQuitting: () => flag === 'quitting',
      isDesiredStopped: () => flag === 'desired',
      launch: async () => {
        launchCalls += 1;
        return { ok: true };
      },
    });
    const result = await guard.execute('GET', async () => {
      throw connectionError('ECONNREFUSED');
    });
    assert.equal(launchCalls, 0, flag);
    assert.equal(result.response.status, 503, flag);
    assert.equal(result.response.headers.get('content-type'), 'application/json', flag);
    assert.equal(result.response.headers.get('retry-after'), '2', flag);
    const payload = await body(result.response);
    assert.equal(payload.error.code, 'runtime_unavailable', flag);
  }
});

test('waiter cap returns an immediate JSON 503 without starting another launch', async () => {
  const launchGate = deferred();
  let launchCalls = 0;
  let healthy = false;
  const guard = createRuntimeGuard({
    maxWaiters: 2,
    launch: () => {
      launchCalls += 1;
      return launchGate.promise;
    },
    refreshEndpoint: () => {
      healthy = true;
    },
  });
  const makeAttempt = async () => {
    if (!healthy) throw connectionError('ECONNREFUSED');
    return new Response('{"ok":true}', { status: 200 });
  };
  const first = guard.execute('GET', makeAttempt);
  await waitFor(() => launchCalls === 1, 'first launch');
  await waitFor(() => guard.state().waiters === 1, 'first waiter');
  const second = guard.execute('GET', makeAttempt);
  await waitFor(() => guard.state().waiters === 2, 'second waiter');
  const third = await guard.execute('GET', makeAttempt);
  assert.equal(third.response.status, 503);
  assert.equal(third.reason, 'busy');
  assert.equal(launchCalls, 1);
  launchGate.resolve({ ok: true });
  const results = await Promise.all([first, second]);
  assert.equal(results[0].response.status, 200);
  assert.equal(results[1].response.status, 200);
  assert.equal(launchCalls, 1);
});

test('a failed endpoint refresh is treated as recovery failure', async () => {
  let launchCalls = 0;
  const guard = createRuntimeGuard({
    launch: async () => {
      launchCalls += 1;
      return { ok: true };
    },
    refreshEndpoint: async () => {
      throw new Error('endpoint missing');
    },
  });
  const result = await guard.execute('GET', async () => {
    throw connectionError('ECONNREFUSED');
  });
  assert.equal(launchCalls, 1);
  assert.equal(result.response.status, 503);
  assert.equal(result.reason, 'launch_failed');
  assert.equal(guard.state().failures, 1);
});

test('default launch timeout and cooldown stay inside the bounded range', () => {
  assert.ok(DEFAULT_LAUNCH_TIMEOUT_MS >= 5000 && DEFAULT_LAUNCH_TIMEOUT_MS <= 10000);
  assert.ok(DEFAULT_COOLDOWN_MS >= 5000 && DEFAULT_COOLDOWN_MS <= 10000);
});
