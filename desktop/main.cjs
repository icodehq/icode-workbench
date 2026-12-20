'use strict';

/**
 * iCode thin Electron shell — spike.
 *
 * This process owns only the native shell: window, menu, host supervision,
 * navigation policy and logging. Product UI lives in the desktop renderer;
 * the Go host owns the backend. Do not add business logic here.
 */

const { app, BrowserWindow, clipboard, dialog, Menu, ipcMain, nativeTheme, protocol, session, shell } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const crypto = require('node:crypto');
const https = require('node:https');
const { Readable } = require('node:stream');
const os = require('node:os');
const path = require('node:path');
const {
  MAX_CLIPBOARD_CHUNK_BYTES,
  MAX_IMPORT_PATHS,
  collectClipboardImportEntries,
  fileListSignature,
  hasWindowsFileListCue,
  parsePowerShellFileDropList,
  readClipboardCopiedFiles,
  readClipboardFileList,
  readWindowsDropEffect,
  writeClipboardFiles,
} = require('./clipboard-files.cjs');
const {
  PREVIEW_SCHEME,
  PREVIEW_PARTITION,
  isPreviewOriginKey,
  parseGrantUrl,
  previewBindingUrl,
  previewUrlOriginKey,
  previewUpstreamPath,
  isAllowedPreviewRequestUrl,
  sanitizePreviewWebviewPreferences,
} = require('./preview-origin.cjs');
const { createWSLManager, emptySnapshot: emptyWSLSnapshot } = require('./wsl-manager.cjs');

const APP_NAME = 'iCode';
const IS_MAC = process.platform === 'darwin';
const WEB_URL = process.env.ICODE_WEB_URL || 'http://127.0.0.1:5175';
const HOST_BIN = process.env.ICODE_HOST_BIN || '';
const HOST_ARGS = parseArgs(process.env.ICODE_HOST_ARGS);
const OPEN_DEVTOOLS = process.env.ICODE_DEVTOOLS === '1';
const THEME = process.env.ICODE_THEME;
const SMOKE = process.env.ICODE_SMOKE === '1';
const UPDATE_E2E = process.env.ICODE_UPDATE_E2E === '1';
const UPDATE_E2E_RESULT = process.env.ICODE_UPDATE_E2E_RESULT || '';
const UPDATE_E2E_TARGET = process.env.ICODE_UPDATE_E2E_TARGET || '';
const UPDATE_E2E_DELAY_MS = Number(process.env.ICODE_UPDATE_E2E_DELAY_MS || 0);
const MOBILE_LISTEN = process.env.ICODE_MOBILE_LISTEN ?? '0.0.0.0:6768';
// The packaged-update E2E serves latest.yml and the installer from a local
// feed. Only the HTTP(S) form is accepted, same as the public override.
const UPDATE_FEED_OVERRIDE = process.env.ICODE_UPDATE_FEED_BASE_URL || '';
const SCREENSHOT = process.env.ICODE_SCREENSHOT || path.join(os.tmpdir(), 'icode-shell.png');

const RUNTIME_DIR = app.isPackaged
  ? path.join(process.resourcesPath, 'runtime', 'bin')
  : path.join(__dirname, 'runtime', 'bin');
const RUNTIME_API = path.join(RUNTIME_DIR, process.platform === 'win32' ? 'icode-api.exe' : 'icode-api');
const RUNTIME_HOST = path.join(RUNTIME_DIR, process.platform === 'win32' ? 'icodelet.exe' : 'icodelet');
const RUNTIME_BRIDGE = path.join(RUNTIME_DIR, 'icode-bridge.mjs');
const RENDERER_DIR = path.join(__dirname, 'renderer', 'dist');
const EMBEDDED_PORT_OVERRIDE = Number(process.env.ICODE_EMBEDDED_PORT || 0);
const EMBEDDED =
  process.env.ICODE_EMBEDDED === '1' ||
  (process.env.ICODE_EMBEDDED !== '0' &&
    !process.env.ICODE_WEB_URL &&
    fs.existsSync(RUNTIME_API) &&
    fs.existsSync(RUNTIME_HOST) &&
    fs.existsSync(path.join(RENDERER_DIR, 'index.html')));
const APP_ORIGIN = 'icode://app';
const LOAD_URL = EMBEDDED ? `${APP_ORIGIN}/` : WEB_URL;

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'icode',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
  {
    scheme: PREVIEW_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

app.setName(APP_NAME);

// Use the legacy app's profile directory in place. The rewrite is an update of
// the same product, not a sibling app: the old icode.sqlite, worktrees and
// Chromium profile stay where they are, and the new host/API databases live in
// the same root. `--user-data-dir` and ICODE_PROFILE_DIR remain explicit
// developer/test overrides.
const HAS_USER_DATA_ARG = process.argv.some((arg) => arg.startsWith('--user-data-dir'));
const PROFILE_DIR = process.env.ICODE_PROFILE_DIR
  ? path.resolve(process.env.ICODE_PROFILE_DIR)
  : HAS_USER_DATA_ARG
    ? app.getPath('userData')
    : path.join(app.getPath('appData'), 'iCode');
fs.mkdirSync(PROFILE_DIR, { recursive: true });
app.setPath('userData', PROFILE_DIR);
app.setPath('sessionData', PROFILE_DIR);
// The host data directory can move; this pointer stays in the fixed profile.
const HOST_LOCATION_FILE = path.join(PROFILE_DIR, 'host-location.json');
const PENDING_MOVE_FILE = `${HOST_LOCATION_FILE}.pending`;

function readHostLocation() {
  try {
    const raw = fs.readFileSync(HOST_LOCATION_FILE, 'utf8');
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && typeof value.dataDir === 'string' && path.isAbsolute(value.dataDir)) {
      return value;
    }
  } catch {
    // Missing or malformed: fall back to the legacy profile layout.
  }
  return null;
}

function readHostDataDir() {
  return readHostLocation()?.dataDir || PROFILE_DIR;
}
// The old app scoped its WSL host and worktree directories this way. Reuse the
// same scope so an in-place update keeps the existing worktrees.
const WSL_SCOPE = crypto.createHash('sha256').update(path.resolve(PROFILE_DIR)).digest('hex').slice(0, 12);

let win = null;
let host = null;
let previewSession = null;
let previewProtocolRegistered = false;
const previewOrigins = new Map();
const PREVIEW_PRELOAD_PATH = path.join(__dirname, 'preview-preload.cjs');
let logDir = null;
let errorShown = false;
let smokeDone = false;
let runtimeError = null;
let autoUpdater = null;
let updateAutoCheck = true;
let updateCheckTimer = null;
let updateIntervalTimer = null;
let updateState = { status: 'disabled', checkedAt: null };
const UPDATE_PREFS_FILE = path.join(PROFILE_DIR, 'desktop-updates.json');
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const embeddedRuntime = { api: null, host: null, adminToken: '', port: 0, caPath: '', caPem: null, certFingerprint: '', localHostId: '' };
let wslManager = null;
let wslBroadcastSeq = 0;
let hostBridgeEnv = process.env;
let hostStopping = false;
let hostRestartAttempt = 0;
let hostRestartTimer = null;
let appQuitting = false;
const HOST_RESTART_DELAYS = [2000, 5000, 10000];
const HOST_STABLE_RESET_MS = 60_000;

function parseArgs(raw) {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.map(String) : [String(value)];
  } catch {
    return [raw];
  }
}

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts
    .map((part) => (typeof part === 'string' ? part : JSON.stringify(part)))
    .join(' ')}`;
  console.log(line);
  try {
    if (!logDir) logDir = app.getPath('logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, 'main.log'), `${line}\n`);
  } catch {
    // Logging must never take the shell down.
  }
}

function startHost() {
  if (!HOST_BIN) {
    log('host not configured (ICODE_HOST_BIN unset); expecting', WEB_URL);
    return;
  }

  log('host starting', { bin: HOST_BIN, args: HOST_ARGS });
  host = spawn(HOST_BIN, HOST_ARGS, {
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  host.stdout.on('data', (chunk) => log('[host]', chunk.toString().trim()));
  host.stderr.on('data', (chunk) => log('[host:err]', chunk.toString().trim()));
  host.on('error', (error) => log('host error', error.message));
  host.on('exit', (code, signal) => {
    log('host exited', { code, signal });
    host = null;
  });
}

function stopHost() {
  if (!host) return;
  log('host stopping');
  try {
    host.kill('SIGTERM');
  } catch (error) {
    log('host stop failed', error.message);
  }
  host = null;
}

function spawnRuntime(name, binary, args, env = process.env) {
  const child = spawn(binary, args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => log(`[${name}]`, chunk.toString().trim()));
  child.stderr.on('data', (chunk) => log(`[${name}:err]`, chunk.toString().trim()));
  child.on('error', (error) => log(`${name} error`, error.message));
  child.on('exit', (code, signal) => log(`${name} exited`, { code, signal }));
  return child;
}

function hostRunArgs() {
  return [
    'run',
    '--data-dir',
    readHostDataDir(),
    '--location-file',
    HOST_LOCATION_FILE,
    '--api-ca',
    embeddedRuntime.caPath,
  ];
}

function startEmbeddedHost() {
  if (hostStopping || appQuitting || !embeddedRuntime.api) return;
  if (hostRestartTimer !== null) {
    clearTimeout(hostRestartTimer);
    hostRestartTimer = null;
  }
  if (fs.existsSync(PENDING_MOVE_FILE)) {
    runPendingStorageMove();
    return;
  }
  const child = spawnRuntime('runtime:host', RUNTIME_HOST, hostRunArgs(), hostBridgeEnv);
  embeddedRuntime.host = child;
  const stableTimer = setTimeout(() => {
    if (embeddedRuntime.host === child) hostRestartAttempt = 0;
  }, HOST_STABLE_RESET_MS);
  child.on('exit', (code, signal) => {
    clearTimeout(stableTimer);
    if (embeddedRuntime.host === child) embeddedRuntime.host = null;
    if (hostStopping || appQuitting) return;
    if (fs.existsSync(PENDING_MOVE_FILE)) {
      runPendingStorageMove();
      return;
    }
    if (hostRestartAttempt >= HOST_RESTART_DELAYS.length) {
      log('embedded host restart limit reached', { code, signal });
      return;
    }
    const delay = HOST_RESTART_DELAYS[hostRestartAttempt];
    hostRestartAttempt += 1;
    log('embedded host will restart', { delay, attempt: hostRestartAttempt });
    hostRestartTimer = setTimeout(() => {
      hostRestartTimer = null;
      startEmbeddedHost();
    }, delay);
  });
}

function runPendingStorageMove() {
  if (hostStopping || appQuitting) return;
  if (hostRestartTimer !== null) {
    clearTimeout(hostRestartTimer);
    hostRestartTimer = null;
  }
  log('storage move pending; running migration');
  let settled = false;
  const finish = (failed, reason) => {
    if (settled) return;
    settled = true;
    if (failed) {
      log('storage move failed', reason);
      try {
        fs.unlinkSync(PENDING_MOVE_FILE);
      } catch {
        // Already gone.
      }
    }
    hostRestartAttempt = 0;
    startEmbeddedHost();
  };
  const child = spawn(RUNTIME_HOST, ['storage-move', '--pending-file', PENDING_MOVE_FILE], {
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => log('[storage-move]', chunk.toString().trim()));
  child.stderr.on('data', (chunk) => log('[storage-move:err]', chunk.toString().trim()));
  child.on('error', (error) => finish(true, error.message));
  child.on('exit', (code, signal) => finish(code !== 0, { code, signal }));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      server.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('could not allocate a local port'));
      });
    });
  });
}

async function embeddedPort() {
  if (Number.isInteger(EMBEDDED_PORT_OVERRIDE) && EMBEDDED_PORT_OVERRIDE > 0 && EMBEDDED_PORT_OVERRIDE < 65536) {
    return EMBEDDED_PORT_OVERRIDE;
  }
  return findFreePort();
}

function updateHostApiUrl(hostData, port) {
  const file = path.join(hostData, 'host.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.apiUrl = `https://127.0.0.1:${port}`;
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

function readLocalHostId(hostData) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(hostData, 'host.json'), 'utf8'));
    return typeof config.hostId === 'string' ? config.hostId : '';
  } catch {
    return '';
  }
}

function apiRequest(pathname, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    if (embeddedRuntime.port === 0 || !embeddedRuntime.caPem) {
      reject(new Error('embedded runtime is not ready'));
      return;
    }
    const request = https.request(
      {
        hostname: '127.0.0.1',
        port: embeddedRuntime.port,
        path: pathname,
        method,
        headers,
        ca: embeddedRuntime.caPem,
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on('error', reject);
    if (body !== null) request.write(body);
    request.end();
  });
}

async function waitForApi() {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const response = await apiRequest('/v1/health');
      if (response.status === 200) return;
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  throw new Error('local API did not become ready');
}

async function waitForHost() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const response = await apiRequest('/v1/hosts', {
        headers: { authorization: `Bearer ${embeddedRuntime.adminToken}` },
      });
      if (response.status === 200) {
        const payload = JSON.parse(response.body.toString('utf8'));
        if (Array.isArray(payload.hosts) && payload.hosts.some((host) => host.online)) return;
      }
    } catch {
      // host still connecting
    }
    await sleep(250);
  }
  log('embedded host did not report online before timeout');
}

function mintEnrollmentToken(apiData) {
  const result = spawnSync(RUNTIME_API, ['enrollment-token', '--data-dir', apiData], {
    encoding: 'utf8',
    timeout: 30000,
  });
  if (result.status !== 0) throw new Error('failed to mint the local enrollment token');
  const token = (result.stdout || '').trim().split(/\s+/).pop();
  if (!token) throw new Error('local enrollment token was empty');
  return token;
}

async function mintRuntimeEnrollmentToken(label, ttlSeconds = 300) {
  const body = Buffer.from(JSON.stringify({ label, ttlSeconds }));
  const response = await apiRequest('/v1/enrollment-tokens', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${embeddedRuntime.adminToken}`,
      'content-type': 'application/json',
      'content-length': String(body.length),
    },
    body,
  });
  if (response.status !== 200) {
    throw new Error(`enrollment token request failed (HTTP ${response.status})`);
  }
  const payload = JSON.parse(response.body.toString('utf8'));
  if (typeof payload.token !== 'string' || payload.token === '') {
    throw new Error('enrollment token response was empty');
  }
  return payload.token;
}

async function listRuntimeHosts() {
  if (embeddedRuntime.port === 0 || !embeddedRuntime.caPem) return [];
  try {
    const response = await apiRequest('/v1/hosts', {
      headers: { authorization: `Bearer ${embeddedRuntime.adminToken}` },
    });
    if (response.status !== 200) return [];
    const payload = JSON.parse(response.body.toString('utf8'));
    return Array.isArray(payload.hosts) ? payload.hosts : [];
  } catch {
    return [];
  }
}

async function revokeRuntimeHost(hostId) {
  const response = await apiRequest(`/v1/hosts/${encodeURIComponent(hostId)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${embeddedRuntime.adminToken}` },
  });
  if (response.status === 200 || response.status === 404) return;
  throw new Error(`host revoke failed (HTTP ${response.status})`);
}

function broadcastWslState() {
  if (!wslManager || !win || win.isDestroyed()) return;
  const seq = ++wslBroadcastSeq;
  wslManager.snapshot().then((snapshot) => {
    if (seq !== wslBroadcastSeq || !win || win.isDestroyed()) return;
    win.webContents.send('wsl:changed', snapshot);
  }).catch(() => undefined);
}

function startWSLManager() {
  if (process.platform !== 'win32' || process.env.ICODE_WSL === '0') return;
  wslManager = createWSLManager({
    platform: process.platform,
    profileDir: PROFILE_DIR,
    runtimeHost: RUNTIME_HOST,
    guestDir: path.join(RUNTIME_DIR, 'wsl'),
    scope: WSL_SCOPE,
    legacyDB: path.join(PROFILE_DIR, 'icode.sqlite'),
    log,
    api: {
      endpoint: () => ({
        apiURL: embeddedRuntime.port > 0 ? `https://127.0.0.1:${embeddedRuntime.port}` : '',
        caPath: embeddedRuntime.caPath,
      }),
      mintToken: (label, ttlSeconds) => mintRuntimeEnrollmentToken(label, ttlSeconds),
      listHosts: listRuntimeHosts,
      revokeHost: revokeRuntimeHost,
    },
    onChange: () => broadcastWslState(),
  });
  void wslManager.start().catch((error) => log('wsl manager failed to start', error.message));
}

function migrateLocalHost(hostData) {
  const legacyDB = path.join(PROFILE_DIR, 'icode.sqlite');
  if (!fs.existsSync(legacyDB)) return;
  const result = spawnSync(
    RUNTIME_HOST,
    ['migrate', '--legacy-db', legacyDB, '--data-dir', hostData, '--host-kind', 'local'],
    { encoding: 'utf8', timeout: 120000 },
  );
  if (result.status !== 0) {
    log('legacy local host migration skipped', (result.stderr || '').trim() || `exit ${result.status}`);
    return;
  }
  const summary = (result.stdout || '').trim();
  if (summary) log('legacy local host migration', summary);
}

async function startEmbeddedRuntime() {
  hostStopping = false;
  const root = PROFILE_DIR;
  const apiData = root;
  const hostData = readHostDataDir();
  fs.mkdirSync(apiData, { recursive: true, mode: 0o700 });
  fs.mkdirSync(hostData, { recursive: true, mode: 0o700 });
  migrateLocalHost(hostData);

  const enrolled = fs.existsSync(path.join(hostData, 'host.json'));
  const tlsDir = path.join(root, 'tls');
  const certificates = spawnSync(RUNTIME_API, ['local-cert', '--dir', tlsDir], {
    encoding: 'utf8',
    timeout: 30000,
  });
  if (certificates.status !== 0) throw new Error('local TLS certificates could not be created');
  embeddedRuntime.caPath = path.join(tlsDir, 'ca.pem');
  embeddedRuntime.caPem = fs.readFileSync(embeddedRuntime.caPath);
  const serverPem = fs.readFileSync(path.join(tlsDir, 'server.pem'), 'utf8');
  embeddedRuntime.certFingerprint = new crypto.X509Certificate(serverPem).fingerprint256;
  let enrollmentToken = enrolled ? '' : mintEnrollmentToken(apiData);
  const port = await embeddedPort();
  embeddedRuntime.port = port;

  embeddedRuntime.api = spawnRuntime('runtime:api', RUNTIME_API, [
    'run',
    '--listen',
    `127.0.0.1:${port}`,
    '--tls-cert',
    path.join(tlsDir, 'server.pem'),
    '--tls-key',
    path.join(tlsDir, 'server-key.pem'),
    '--data-dir',
    apiData,
    '--mobile-listen',
    MOBILE_LISTEN,
  ]);
  await waitForApi();
  embeddedRuntime.adminToken = fs.readFileSync(path.join(apiData, 'admin.token'), 'utf8').trim();
  if (enrolled) updateHostApiUrl(hostData, port);

  if (!enrolled) {
    const result = spawnSync(
      RUNTIME_HOST,
      [
        'enroll',
        '--api',
        `https://127.0.0.1:${port}`,
        '--api-ca',
        embeddedRuntime.caPath,
        '--token',
        enrollmentToken,
        '--name',
        os.hostname() || 'local',
        '--data-dir',
        hostData,
      ],
      { encoding: 'utf8', timeout: 60000 },
    );
    enrollmentToken = '';
    if (result.status !== 0) throw new Error('local host enrollment failed');
  }

  // The packaged bridge runs on Electron's bundled Node so users do not need
  // a system Node install. ELECTRON_RUN_AS_NODE only affects that child.
  const bridgeEnv = fs.existsSync(RUNTIME_BRIDGE)
    ? {
        ...process.env,
        ICODE_BRIDGE_NODE: process.execPath,
        ICODE_BRIDGE_SCRIPT: RUNTIME_BRIDGE,
        ICODE_BRIDGE_ENV: JSON.stringify({ ELECTRON_RUN_AS_NODE: '1' }),
      }
    : process.env;
  hostBridgeEnv = bridgeEnv;
  embeddedRuntime.localHostId = readLocalHostId(hostData);
  startEmbeddedHost();
  await waitForHost();
  log('embedded runtime ready', {
    api: `https://127.0.0.1:${port}`,
    host: os.hostname() || 'local',
    dataRoot: root,
    hostData,
  });
  startWSLManager();
}

function stopEmbeddedRuntime() {
  hostStopping = true;
  if (hostRestartTimer !== null) {
    clearTimeout(hostRestartTimer);
    hostRestartTimer = null;
  }
  if (wslManager) {
    try {
      wslManager.dispose();
    } catch (error) {
      log('wsl manager stop failed', error.message);
    }
    wslManager = null;
  }
  for (const [name, child] of [
    ['host', embeddedRuntime.host],
    ['api', embeddedRuntime.api],
  ]) {
    if (!child) continue;
    try {
      log(`embedded ${name} stopping`);
      child.kill('SIGTERM');
    } catch (error) {
      log(`embedded ${name} stop failed`, error.message);
    }
  }
  embeddedRuntime.host = null;
  embeddedRuntime.api = null;
  embeddedRuntime.adminToken = '';
  embeddedRuntime.port = 0;
  embeddedRuntime.caPath = '';
  embeddedRuntime.caPem = null;
  embeddedRuntime.certFingerprint = '';
  embeddedRuntime.localHostId = '';
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.icc': 'application/vnd.iccprofile',
  '.map': 'application/json; charset=utf-8',
};

function contentType(file) {
  return MIME_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

async function serveRenderer(url) {
  const root = path.resolve(RENDERER_DIR);
  const pathname = decodeURIComponent(url.pathname) || '/';
  const requested = pathname === '/' ? '/index.html' : pathname;
  const file = path.resolve(root, `.${requested}`);
  if (file !== root && !file.startsWith(`${root}${path.sep}`)) {
    return new Response('Not found', { status: 404 });
  }
  try {
    const data = await fs.promises.readFile(file);
    const headers = { 'content-type': contentType(file) };
    if (path.extname(file).toLowerCase() === '.html') {
      const socketSource = embeddedRuntime.port > 0 ? ` wss://127.0.0.1:${embeddedRuntime.port}` : '';
      headers['content-security-policy'] =
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob: https:; font-src 'self' data: blob:; media-src 'self' data: blob:; " +
        "worker-src 'self' blob:; " +
        `connect-src 'self'${socketSource}; ` +
        "object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'self' icode-preview:";
    }
    return new Response(data, { headers });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

async function proxyApi(request, url) {
  if (!embeddedRuntime.adminToken || embeddedRuntime.port === 0 || !embeddedRuntime.caPem) {
    return new Response('Local runtime is not ready', { status: 503 });
  }
  const method = request.method.toUpperCase();
  const headers = {};
  for (const [name, value] of request.headers.entries()) {
    if (['host', 'origin', 'referer', 'connection', 'authorization'].includes(name)) continue;
    headers[name] = value;
  }
  headers.authorization = `Bearer ${embeddedRuntime.adminToken}`;
  const body = ['GET', 'HEAD'].includes(method) ? null : Buffer.from(await request.arrayBuffer());

  return new Promise((resolve) => {
    const upstream = https.request(
      {
        hostname: '127.0.0.1',
        port: embeddedRuntime.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        ca: embeddedRuntime.caPem,
      },
      (response) => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) responseHeaders.append(name, item);
          } else {
            responseHeaders.set(name, value);
          }
        }
        const noBody = response.statusCode === 204 || response.statusCode === 304;
        resolve(
          new Response(noBody ? null : Readable.toWeb(response), {
            status: response.statusCode ?? 502,
            statusText: response.statusMessage,
            headers: responseHeaders,
          }),
        );
      },
    );
    upstream.on('error', (error) => {
      log('api proxy failed', error.message);
      resolve(new Response('Local API request failed', { status: 502 }));
    });
    if (body !== null) upstream.write(body);
    upstream.end();
  });
}

function previewAvailable() {
  return EMBEDDED && embeddedRuntime.port > 0 &&
    embeddedRuntime.adminToken.length > 0 && Boolean(embeddedRuntime.caPem);
}

function previewProtocolError(status, message) {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function handlePreviewProtocolRequest(request) {
  if (!previewAvailable()) return previewProtocolError(503, 'Preview runtime is not ready');
  const method = String(request.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return previewProtocolError(405, 'Method not allowed');
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return previewProtocolError(400, 'Bad request');
  }
  const originKey = url.hostname.toLowerCase();
  const binding = isPreviewOriginKey(originKey) ? previewOrigins.get(originKey) : null;
  if (!binding) return previewProtocolError(404, 'Not found');
  const headers = {};
  for (const name of ['accept', 'accept-language', 'range', 'if-range', 'sec-fetch-dest', 'sec-fetch-mode']) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  if (!headers['sec-fetch-dest']) {
    headers['sec-fetch-dest'] = /text\/html/i.test(headers.accept || '') ? 'document' : 'empty';
  }
  headers.authorization = `Bearer ${embeddedRuntime.adminToken}`;

  return new Promise((resolve) => {
    const upstream = https.request(
      {
        hostname: '127.0.0.1',
        port: embeddedRuntime.port,
        path: previewUpstreamPath(binding.grantId, url.pathname, url.search),
        method,
        headers,
        ca: embeddedRuntime.caPem,
      },
      (response) => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (value === undefined) continue;
          const lower = name.toLowerCase();
          if (['set-cookie', 'connection', 'keep-alive', 'transfer-encoding'].includes(lower)) continue;
          if (Array.isArray(value)) {
            for (const item of value) responseHeaders.append(name, item);
          } else {
            responseHeaders.set(name, value);
          }
        }
        const noBody = response.statusCode === 204 || response.statusCode === 304 || method === 'HEAD';
        resolve(
          new Response(noBody ? null : Readable.toWeb(response), {
            status: response.statusCode ?? 502,
            statusText: response.statusMessage,
            headers: responseHeaders,
          }),
        );
      },
    );
    upstream.on('error', (error) => {
      log('preview protocol failed', error.message);
      resolve(previewProtocolError(502, 'Preview unavailable'));
    });
    upstream.end();
  });
}

function registerPreviewProtocol() {
  if (previewProtocolRegistered) return;
  if (previewSession === null) return;
  previewProtocolRegistered = true;
  // The preview lives in its own persistent session, and Electron custom
  // scheme handlers are per-session: register on the preview session so the
  // isolated origin resolves there and never on the shell's default session.
  previewSession.protocol.handle(PREVIEW_SCHEME, handlePreviewProtocolRequest);
}

function configurePreviewSession() {
  if (previewSession !== null) return;
  previewSession = session.fromPartition(PREVIEW_PARTITION);
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  previewSession.setPermissionCheckHandler(() => false);
  previewSession.on('will-download', (event) => {
    event.preventDefault();
  });
  previewSession.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isAllowedPreviewRequestUrl(details.url);
    if (!allowed) log('blocked preview request', details.url);
    callback({ cancel: !allowed });
  });
}

function isAllowedPreviewNavigation(value) {
  const originKey = previewUrlOriginKey(value);
  return originKey !== null && previewOrigins.has(originKey);
}

function hardenPreviewWebviewAttach(webPreferences, params) {
  if (!webPreferences || !params) return false;
  const requestedPartition =
    typeof webPreferences.partition === 'string' && webPreferences.partition !== ''
      ? webPreferences.partition
      : typeof params.partition === 'string'
        ? params.partition
        : '';
  if (requestedPartition !== PREVIEW_PARTITION) return false;
  const src = typeof params.src === 'string' ? params.src : '';
  const originKey = previewUrlOriginKey(src);
  if (!originKey || !previewOrigins.has(originKey)) return false;
  return sanitizePreviewWebviewPreferences(webPreferences, params, PREVIEW_PRELOAD_PATH);
}

function installWebContentsGuard(contents) {
  contents.on('will-attach-webview', (attachEvent, webPreferences, params) => {
    const admitted = Boolean(
      win && !win.isDestroyed() && contents === win.webContents &&
      hardenPreviewWebviewAttach(webPreferences, params),
    );
    if (!admitted) {
      log('blocked webview attach', {
        mainContents: Boolean(win && contents === win.webContents),
        partition: typeof webPreferences?.partition === 'string' ? webPreferences.partition : '',
        paramPartition: typeof params?.partition === 'string' ? params.partition : '',
        src: typeof params?.src === 'string' ? params.src : '',
      });
      attachEvent.preventDefault();
    }
  });
  if (contents.getType() === 'webview') {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    if (previewSession !== null && contents.session === previewSession) {
      contents.on('will-navigate', (event, url) => {
        if (!isAllowedPreviewNavigation(url)) {
          event.preventDefault();
          log('blocked preview navigation', url);
        }
      });
      contents.on('will-redirect', (event, url) => {
        if (!isAllowedPreviewNavigation(url)) {
          event.preventDefault();
          log('blocked preview redirect', url);
        }
      });
      if (typeof contents.setWebRTCIPHandlingPolicy === 'function') {
        contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      }
    }
  }
}

function registerAppProtocol() {
  protocol.handle('icode', async (request) => {
    const url = new URL(request.url);
    if (url.pathname === '/v1' || url.pathname.startsWith('/v1/')) {
      return proxyApi(request, url);
    }
    return serveRenderer(url);
  });
}

function updateFeedURL() {
  const raw = process.env.ICODE_UPDATE_URL || UPDATE_FEED_OVERRIDE;
  if (!/^https?:\/\//i.test(raw)) return '';
  return raw.replace(/\/+$/, '');
}

function writeUpdateE2EResult(value) {
  if (!UPDATE_E2E || !UPDATE_E2E_RESULT) return;
  try {
    fs.writeFileSync(UPDATE_E2E_RESULT, value, 'utf8');
  } catch (error) {
    log('update e2e result write failed', error.message);
  }
}

function readUpdatePreferences() {
  try {
    const value = JSON.parse(fs.readFileSync(UPDATE_PREFS_FILE, 'utf8'));
    return { autoCheck: value.autoCheck !== false };
  } catch {
    return { autoCheck: true };
  }
}

function writeUpdatePreferences() {
  try {
    fs.mkdirSync(path.dirname(UPDATE_PREFS_FILE), { recursive: true });
    fs.writeFileSync(UPDATE_PREFS_FILE, JSON.stringify({ autoCheck: updateAutoCheck }), 'utf8');
  } catch (error) {
    log('update preference write failed', error.message);
  }
}

function updateSnapshot() {
  return {
    ...updateState,
    autoCheck: updateAutoCheck,
    currentVersion: app.getVersion(),
    supported: autoUpdater !== null,
  };
}

function broadcastUpdateState() {
  if (win && !win.isDestroyed()) {
    win.webContents.send('updates:state', updateSnapshot());
  }
}

function setUpdateState(patch) {
  updateState = { ...updateState, ...patch };
  broadcastUpdateState();
}

function runUpdateCheck() {
  if (!autoUpdater) return;
  setUpdateState({ status: 'checking', message: undefined, percent: undefined });
  autoUpdater.checkForUpdates().catch((error) => {
    log('update check failed', error.message);
    setUpdateState({ status: 'error', message: error.message });
  });
}

function downloadUpdate() {
  if (!autoUpdater) return false;
  setUpdateState({ status: 'downloading', percent: 0, message: undefined });
  autoUpdater.downloadUpdate().catch((error) => {
    log('update download failed', error.message);
    setUpdateState({ status: 'error', message: error.message });
  });
  return true;
}

function installUpdate() {
  if (!autoUpdater) return false;
  // Silent install + relaunch: the assisted NSIS installer would otherwise
  // show its wizard and wait for a person.
  autoUpdater.quitAndInstall(true, true);
  return true;
}

function scheduleUpdateChecks(delayMs) {
  if (updateCheckTimer !== null) clearTimeout(updateCheckTimer);
  if (updateIntervalTimer !== null) clearInterval(updateIntervalTimer);
  updateCheckTimer = null;
  updateIntervalTimer = null;
  if (!autoUpdater || !updateAutoCheck) return;
  updateCheckTimer = setTimeout(() => {
    updateCheckTimer = null;
    runUpdateCheck();
  }, delayMs);
  updateIntervalTimer = setInterval(() => runUpdateCheck(), UPDATE_CHECK_INTERVAL_MS);
}

function setupUpdates() {
  // The relaunched build reports success through the startup hook and quits;
  // it must not start another update cycle.
  if (UPDATE_E2E && UPDATE_E2E_TARGET && app.getVersion() === UPDATE_E2E_TARGET) {
    return;
  }
  const e2e = UPDATE_E2E && UPDATE_E2E_TARGET !== '';
  const prefs = readUpdatePreferences();
  updateAutoCheck = prefs.autoCheck;
  const feed = updateFeedURL();
  // electron-builder writes app-update.yml into resources when built with
  // ICODE_UPDATE_FEED; electron-updater reads it by default.
  const packagedFeed = app.isPackaged &&
    fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
  if (!app.isPackaged || (feed.length === 0 && !packagedFeed)) {
    log('updater disabled', {
      packaged: app.isPackaged,
      runtimeFeed: feed.length > 0,
      packagedFeed,
    });
    updateState = { status: 'disabled', checkedAt: null };
    broadcastUpdateState();
    return;
  }
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (error) {
    log('updater unavailable', error.message);
    updateState = { status: 'disabled', checkedAt: null, message: error.message };
    broadcastUpdateState();
    return;
  }
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  if (feed.length > 0) {
    autoUpdater.setFeedURL({ provider: 'generic', url: feed });
  }
  autoUpdater.logger = {
    info: (...args) => log('[updates]', ...args),
    warn: (...args) => log('[updates]', ...args),
    error: (...args) => log('[updates]', ...args),
    debug: (...args) => log('[updates]', ...args),
  };
  const e2eFail = (error) => {
    log('update e2e failed', error);
    writeUpdateE2EResult(`error:${error}`);
    app.exit(2);
  };
  autoUpdater.on('checking-for-update', () => {
    setUpdateState({ status: 'checking', message: undefined, percent: undefined });
  });
  autoUpdater.on('error', (error) => {
    log('update error', error.message);
    if (e2e) e2eFail(error.message);
    setUpdateState({ status: 'error', message: error.message });
  });
  autoUpdater.on('update-not-available', (info) => {
    log('update not available', info.version);
    if (e2e) e2eFail(`not-available:${info.version}`);
    setUpdateState({
      status: 'not-available',
      version: info.version,
      percent: undefined,
      checkedAt: Date.now(),
    });
  });
  autoUpdater.on('update-available', (info) => {
    log('update available', info.version);
    if (e2e) {
      if (info.version !== UPDATE_E2E_TARGET) {
        e2eFail(`available:${info.version}`);
        return;
      }
      downloadUpdate();
      return;
    }
    setUpdateState({
      status: 'available',
      version: info.version,
      percent: undefined,
      checkedAt: Date.now(),
    });
  });
  autoUpdater.on('download-progress', (progress) => {
    log('update download', `${Math.round(progress.percent)}%`);
    setUpdateState({ status: 'downloading', percent: Math.round(progress.percent) });
  });
  autoUpdater.on('update-downloaded', (info) => {
    log('update downloaded', info.version);
    if (e2e) {
      autoUpdater.quitAndInstall(true, true);
      return;
    }
    setUpdateState({
      status: 'downloaded',
      version: info.version,
      percent: 100,
      checkedAt: Date.now(),
    });
  });
  updateState = { status: 'idle', checkedAt: null };
  broadcastUpdateState();
  const delay = UPDATE_E2E && UPDATE_E2E_TARGET && Number.isFinite(UPDATE_E2E_DELAY_MS) && UPDATE_E2E_DELAY_MS > 0
    ? UPDATE_E2E_DELAY_MS
    : 8000;
  if (e2e) {
    // The packaged-update E2E must check regardless of the saved preference.
    setTimeout(() => {
      if (!autoUpdater) return;
      setUpdateState({ status: 'checking', message: undefined, percent: undefined });
      autoUpdater.checkForUpdates().catch((error) => {
        log('update check failed', error.message);
        e2eFail(`check:${error.message}`);
      });
    }, delay);
  } else {
    scheduleUpdateChecks(delay);
  }
}

function errorPage(title, detail) {
  const logPath = path.join(logDir || '', 'main.log');
  const body = `
    <!doctype html>
    <meta charset="utf-8">
    <title>iCode — startup error</title>
    <style>
      :root { color-scheme: dark; }
      body {
        margin: 0; min-height: 100vh; display: grid; place-items: center;
        background: #121715; color: #e5ebe6;
        font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
      }
      main { width: min(620px, calc(100vw - 48px)); }
      h1 { margin: 0 0 12px; font-size: 24px; letter-spacing: -0.02em; }
      p { margin: 0 0 12px; color: #96a39b; }
      pre {
        margin: 16px 0; padding: 14px 16px; overflow: auto;
        background: #181d1b; border: 1px solid #313a35; border-radius: 10px;
        color: #c1ccc4; font: 12px/1.6 ui-monospace, "SF Mono", Consolas, monospace;
        white-space: pre-wrap; word-break: break-word;
      }
      a { color: #8fcbb9; }
    </style>
    <main>
      <h1>${escapeHtml(title)}</h1>
      <p>iCode could not load the workbench. The shell stayed alive so the error is visible.</p>
      <pre>${escapeHtml(JSON.stringify(detail, null, 2))}</pre>
      <p>Load URL: <code>${escapeHtml(LOAD_URL)}</code></p>
      <p>Log: <code>${escapeHtml(logPath)}</code></p>
      <p><a href="${escapeHtml(LOAD_URL)}">Retry</a></p>
    </main>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(body)}`;
}

function showError(title, detail) {
  if (!win || win.isDestroyed() || errorShown) return;
  errorShown = true;
  log('showing error page', { title, detail });
  win.loadURL(errorPage(title, detail)).catch((error) => log('error page failed', error.message));
}

function isShellSender(event) {
  return Boolean(win && !win.isDestroyed() && event.sender === win.webContents);
}

// Binary Open externally / Save a copy. The renderer never sees the admin
// token; the main process streams the file through the embedded API into a
// private temp directory, then hands it to the OS or a Save dialog.
const DOWNLOAD_TEMP_DIRS = new Set();

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function safeDownloadName(value) {
  const base = path.basename(typeof value === 'string' ? value : '');
  let sanitized = base
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  if (sanitized === '' || sanitized === '.' || sanitized === '..') sanitized = 'download';
  if (WINDOWS_RESERVED_NAME.test(sanitized)) sanitized = `_${sanitized}`;
  return sanitized.slice(0, 180) || 'download';
}

function fileDownloadRequest(request) {
  if (request === null || typeof request !== 'object') return null;
  const hostId = typeof request.hostId === 'string' ? request.hostId : '';
  const worktreeId = typeof request.worktreeId === 'string' ? request.worktreeId : '';
  const filePath = typeof request.path === 'string' ? request.path : '';
  if (hostId === '' || worktreeId === '' || filePath === '') return null;
  const query = new URLSearchParams({ path: filePath });
  return {
    pathname: `/v1/hosts/${encodeURIComponent(hostId)}/worktrees/${encodeURIComponent(worktreeId)}/file/download?${query.toString()}`,
    fileName: safeDownloadName(
      typeof request.fileName === 'string' && request.fileName !== ''
        ? request.fileName
        : filePath,
    ),
  };
}

function removeDownloadTempDir(directory) {
  try {
    fs.rmSync(directory, { recursive: true, force: true });
    DOWNLOAD_TEMP_DIRS.delete(directory);
  } catch {
    // A still-open file on Windows can block removal; quit cleanup retries.
  }
}

function cleanupDownloadTempDirs() {
  for (const directory of [...DOWNLOAD_TEMP_DIRS]) removeDownloadTempDir(directory);
}

function markDownloadedFile(file) {
  if (process.platform !== 'win32') return;
  try {
    // Mark as Internet-zone so Office opens it in Protected View.
    fs.writeFileSync(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n', 'utf8');
  } catch {
    // Best effort: the file still opens without the mark.
  }
}

function downloadToTemp(request) {
  return new Promise((resolve, reject) => {
    const target = fileDownloadRequest(request);
    if (target === null) {
      reject(new Error('invalid file request'));
      return;
    }
    if (!embeddedRuntime.adminToken || embeddedRuntime.port === 0 || !embeddedRuntime.caPem) {
      reject(new Error('embedded runtime is not ready'));
      return;
    }
    let directory = '';
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      if (directory !== '') removeDownloadTempDir(directory);
      reject(error instanceof Error ? error : new Error('download failed'));
    };
    try {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'icode-download-'));
      DOWNLOAD_TEMP_DIRS.add(directory);
    } catch (error) {
      fail(error);
      return;
    }
    const file = path.join(directory, target.fileName);
    const upstream = https.request(
      {
        hostname: '127.0.0.1',
        port: embeddedRuntime.port,
        path: target.pathname,
        method: 'GET',
        headers: { authorization: `Bearer ${embeddedRuntime.adminToken}` },
        ca: embeddedRuntime.caPem,
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          fail(new Error(`download failed (${response.statusCode ?? 0})`));
          return;
        }
        const stream = fs.createWriteStream(file, { mode: 0o600 });
        response.pipe(stream);
        stream.on('finish', () => {
          if (settled) return;
          settled = true;
          markDownloadedFile(file);
          resolve({ file, directory });
        });
        stream.on('error', fail);
        response.on('error', fail);
      },
    );
    upstream.setTimeout(120000, () => upstream.destroy(new Error('download timed out')));
    upstream.on('error', fail);
    upstream.end();
  });
}

ipcMain.handle('files:open-external', async (event, request) => {
  if (!isShellSender(event)) return { ok: false, reason: 'forbidden' };
  try {
    const download = await downloadToTemp(request);
    const failure = await shell.openPath(download.file);
    if (failure !== '') {
      removeDownloadTempDir(download.directory);
      return { ok: false, reason: 'open_failed' };
    }
    // Keep the temp copy until quit: the external app may still be reading it.
    return { ok: true };
  } catch {
    return { ok: false, reason: 'download_failed' };
  }
});

ipcMain.handle('shell:open-external-url', async (event, value) => {
  if (!isShellSender(event)) return { ok: false, reason: 'forbidden' };
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048 || value.includes('\0')) {
    return { ok: false, reason: 'invalid_request' };
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: 'invalid_request' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'unsupported_scheme' };
  }
  try {
    await shell.openExternal(parsed.toString());
    return { ok: true };
  } catch {
    return { ok: false, reason: 'open_failed' };
  }
});

ipcMain.handle('files:open-path', async (event, absolutePath) => {
  if (!isShellSender(event)) return { ok: false, reason: 'forbidden' };
  if (typeof absolutePath !== 'string' || absolutePath.length === 0 ||
      absolutePath.length > 4096 || absolutePath.includes('\0') ||
      !path.isAbsolute(absolutePath)) {
    return { ok: false, reason: 'invalid_request' };
  }
  try {
    fs.statSync(absolutePath);
    const failure = await shell.openPath(absolutePath);
    return failure === '' ? { ok: true } : { ok: false, reason: 'open_failed' };
  } catch {
    return { ok: false, reason: 'not_found' };
  }
});

ipcMain.handle('files:reveal-in-os', async (event, absolutePath) => {
  if (!isShellSender(event)) return { ok: false, reason: 'forbidden' };
  if (typeof absolutePath !== 'string' || absolutePath.length === 0 ||
      absolutePath.length > 4096 || absolutePath.includes('\0') ||
      !path.isAbsolute(absolutePath)) {
    return { ok: false, reason: 'invalid_request' };
  }
  try {
    const info = fs.statSync(absolutePath);
    if (info.isDirectory()) {
      const failure = await shell.openPath(absolutePath);
      return failure === '' ? { ok: true } : { ok: false, reason: 'open_failed' };
    }
    shell.showItemInFolder(absolutePath);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'not_found' };
  }
});
ipcMain.handle('files:save-copy', async (event, request) => {
  if (!isShellSender(event) || !win || win.isDestroyed()) return { ok: false, reason: 'forbidden' };
  let download = null;
  try {
    const target = fileDownloadRequest(request);
    if (target === null) return { ok: false, reason: 'invalid_request' };
    download = await downloadToTemp(request);
    const result = await dialog.showSaveDialog(win, {
      title: 'Save a copy',
      defaultPath: path.join(app.getPath('downloads'), target.fileName),
    });
    if (result.canceled || !result.filePath) {
      removeDownloadTempDir(download.directory);
      return { ok: false, reason: 'cancelled' };
    }
    try {
      fs.copyFileSync(download.file, result.filePath);
    } catch {
      removeDownloadTempDir(download.directory);
      return { ok: false, reason: 'write_failed' };
    }
    removeDownloadTempDir(download.directory);
    return { ok: true };
  } catch {
    if (download !== null) removeDownloadTempDir(download.directory);
    return { ok: false, reason: 'download_failed' };
  }
});

ipcMain.on('window:minimize', (event) => {
  if (isShellSender(event)) win.minimize();
});
ipcMain.on('window:toggle-maximize', (event) => {
  if (!isShellSender(event)) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.on('window:close', (event) => {
  if (isShellSender(event)) win.close();
});
ipcMain.handle('window:is-maximized', (event) => (isShellSender(event) ? win.isMaximized() : false));
ipcMain.handle('app:version', (event) => {
  if (!isShellSender(event)) return '';
  return app.getVersion();
});
ipcMain.handle('updates:state', (event) => (isShellSender(event) ? updateSnapshot() : null));
ipcMain.handle('updates:check', (event) => {
  if (!isShellSender(event)) return null;
  runUpdateCheck();
  return updateSnapshot();
});
ipcMain.handle('updates:download', (event) => {
  if (!isShellSender(event)) return null;
  downloadUpdate();
  return updateSnapshot();
});
ipcMain.handle('updates:install', (event) => {
  if (!isShellSender(event)) return false;
  return installUpdate();
});
ipcMain.handle('updates:set-auto-check', (event, enabled) => {
  if (!isShellSender(event)) return null;
  updateAutoCheck = Boolean(enabled);
  writeUpdatePreferences();
  scheduleUpdateChecks(8000);
  broadcastUpdateState();
  return updateSnapshot();
});
ipcMain.on('app:legacy-locale', (event) => {
  if (!isShellSender(event)) {
    event.returnValue = '';
    return;
  }
  let locale = '';
  try {
    const preferences = JSON.parse(fs.readFileSync(path.join(PROFILE_DIR, 'preferences.json'), 'utf8'));
    const value = typeof preferences.locale === 'string' ? preferences.locale : '';
    if (value === 'zh') locale = 'zh-CN';
    else if (['en', 'zh-CN', 'de', 'es', 'fr', 'ja', 'ko', 'pt-BR'].includes(value)) locale = value;
  } catch {
    // No legacy preferences or unreadable JSON: keep the system default.
  }
  event.returnValue = locale;
});
ipcMain.handle('runtime:info', (event) => {
  if (!isShellSender(event)) return null;
  const ready = EMBEDDED && embeddedRuntime.port > 0 && embeddedRuntime.adminToken.length > 0;
  return {
    embedded: EMBEDDED,
    apiOrigin: ready ? `https://127.0.0.1:${embeddedRuntime.port}` : null,
    wsOrigin: ready ? `wss://127.0.0.1:${embeddedRuntime.port}` : null,
    localHostId: embeddedRuntime.localHostId || null,
  };
});
ipcMain.handle('wsl:snapshot', async (event) => {
  if (!isShellSender(event)) return null;
  return wslManager ? wslManager.snapshot() : emptyWSLSnapshot(false);
});
ipcMain.handle('wsl:refresh', async (event) => {
  if (!isShellSender(event)) return null;
  return wslManager ? wslManager.refresh() : emptyWSLSnapshot(false);
});
ipcMain.handle('wsl:add', async (event, distro) => {
  if (!isShellSender(event)) return null;
  if (!wslManager) throw new Error('WSL is unavailable.');
  if (typeof distro !== 'string' || distro.trim() === '' || distro.length > 200) {
    throw new Error('Choose a WSL distribution.');
  }
  return wslManager.add(distro);
});
ipcMain.handle('wsl:remove', async (event, distro) => {
  if (!isShellSender(event)) return null;
  if (!wslManager) throw new Error('WSL is unavailable.');
  if (typeof distro !== 'string' || distro.trim() === '') throw new Error('Choose a WSL host.');
  return wslManager.remove(distro);
});
ipcMain.handle('wsl:retry', async (event, distro) => {
  if (!isShellSender(event)) return null;
  if (!wslManager) throw new Error('WSL is unavailable.');
  if (typeof distro !== 'string' || distro.trim() === '') throw new Error('Choose a WSL host.');
  return wslManager.retry(distro);
});
ipcMain.handle('wsl:remove-by-host-id', async (event, hostId) => {
  if (!isShellSender(event)) return false;
  if (!wslManager || typeof hostId !== 'string' || hostId === '') return false;
  try {
    return await wslManager.removeByHostId(hostId);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error));
  }
});
ipcMain.on('html-preview:config', (event) => {
  event.returnValue = isShellSender(event) && previewAvailable()
    ? { enabled: true, partition: PREVIEW_PARTITION }
    : { enabled: false, partition: PREVIEW_PARTITION };
});
ipcMain.handle('html-preview:bind-origin', (event, originKey, grantUrl) => {
  if (!isShellSender(event) || !previewAvailable()) return { error: 'unavailable' };
  if (!isPreviewOriginKey(originKey)) return { error: 'invalid_request' };
  const grant = parseGrantUrl(grantUrl);
  if (!grant) return { error: 'invalid_request' };
  const url = previewBindingUrl(originKey, grant.entryPath);
  if (!url) return { error: 'invalid_request' };
  const bindingId = crypto.randomBytes(16).toString('hex');
  previewOrigins.set(originKey, { grantId: grant.grantId, bindingId });
  return { url, bindingId };
});
ipcMain.on('html-preview:unbind-origin', (event, originKey, bindingId) => {
  if (!isShellSender(event) || typeof originKey !== 'string' || typeof bindingId !== 'string') return;
  const binding = previewOrigins.get(originKey);
  if (!binding || binding.bindingId !== bindingId) return;
  previewOrigins.delete(originKey);
});
ipcMain.handle('clipboard:read-text', (event) => {
  if (!isShellSender(event)) return '';
  return clipboard.readText();
});
ipcMain.handle('clipboard:write-text', (event, text) => {
  if (!isShellSender(event) || typeof text !== 'string') return false;
  clipboard.writeText(text);
  return true;
});
ipcMain.handle('clipboard:read-copied-files', (event) => {
  if (!isShellSender(event)) return [];
  return readClipboardCopiedFiles(clipboard).catch(() => []);
});

const CLIPBOARD_IMPORT_TTL_MS = 60 * 60 * 1000;
const MAX_CLIPBOARD_WRITE_PATH_BYTES = 256 * 1024;
const clipboardImportSessions = new Map();

function releaseClipboardImportSession(sessionId) {
  const session = clipboardImportSessions.get(sessionId);
  if (!session) return false;
  if (session.timer !== null) clearTimeout(session.timer);
  clipboardImportSessions.delete(sessionId);
  return true;
}

function clearClipboardImportSessions() {
  for (const sessionId of [...clipboardImportSessions.keys()]) {
    releaseClipboardImportSession(sessionId);
  }
}

function runClipboardProcess(spec) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let stdout = '';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve({ stdout, ...result });
    };
    let child;
    try {
      child = spawn(spec.program, spec.args, {
        env: spec.env ?? process.env,
        // Clipboard selection helpers can fork an owner process; only pipe
        // stdout for helpers whose output we actually read.
        stdio: ['pipe', spec.captureOutput === true ? 'pipe' : 'ignore', 'ignore'],
        windowsHide: true,
      });
    } catch {
      finish({ code: 1, timedOut: false });
      return;
    }
    if (child.stdout !== null) {
      child.stdout.on('data', (chunk) => {
        if (stdout.length >= 256 * 1024) return;
        stdout += chunk.toString('utf8');
      });
    }
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // The helper already exited or could not be signalled.
      }
      finish({ code: 1, timedOut: true });
    }, spec.timeoutMs ?? 15000);
    if (typeof timer.unref === 'function') timer.unref();
    child.on('error', () => finish({ code: 1, timedOut: false }));
    child.on('close', (code) => finish({ code: code ?? 1, timedOut: false }));
    try {
      if (typeof spec.input === 'string') child.stdin.end(spec.input);
      else child.stdin.end();
    } catch {
      // Ignore stdin errors; the close/error handlers report the outcome.
    }
  });
}

function windowsPowerShellPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const candidate = path.join(
    root,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  return fs.existsSync(candidate) ? candidate : 'powershell.exe';
}

async function readNativeClipboardFileList() {
  const list = readClipboardFileList(clipboard);
  if (process.platform !== 'win32' || list.paths.length > 0) return list;
  if (!hasWindowsFileListCue(clipboard)) return list;
  // Explorer multi-file copies expose only the first path through FileNameW;
  // WinForms reads the complete CF_HDROP file list.
  const result = await runClipboardProcess({
    program: windowsPowerShellPath(),
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-Command',
      'Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $files = [System.Windows.Forms.Clipboard]::GetFileDropList(); if ($files.Count -gt 0) { ConvertTo-Json -InputObject $files -Compress }',
    ],
    captureOutput: true,
    timeoutMs: 5000,
  });
  if (result.timedOut || result.code !== 0) return list;
  const paths = parsePowerShellFileDropList(result.stdout);
  if (paths.length === 0) return list;
  return { operation: readWindowsDropEffect(clipboard), paths };
}

async function readClipboardImportFileChunk(filePath, offset, length) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const result = await handle.read(buffer, read, length - read, offset + read);
      if (result.bytesRead === 0) break;
      read += result.bytesRead;
    }
    if (read !== length) {
      throw new Error('The clipboard file changed before it could be copied.');
    }
    return buffer;
  } finally {
    await handle.close().catch(() => {});
  }
}

ipcMain.handle('clipboard:read-file-list-signature', async (event) => {
  if (!isShellSender(event)) return null;
  const list = await readNativeClipboardFileList();
  return list.paths.length > 0 ? fileListSignature(list.operation, list.paths) : null;
});

ipcMain.handle('clipboard:read-file-import-snapshot', async (event) => {
  if (!isShellSender(event)) return { ok: false, error: 'Not allowed.' };
  const list = await readNativeClipboardFileList();
  if (list.paths.length === 0) return { ok: true, snapshot: null };
  let collected;
  try {
    collected = await collectClipboardImportEntries(list.paths);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error && error.message !== ''
        ? error.message
        : 'Could not read the copied files.',
    };
  }
  if (collected.entries.length === 0) {
    return {
      ok: false,
      error: collected.problems[0] ?? 'Nothing to import.',
    };
  }
  const sessionId = crypto.randomUUID();
  const timer = setTimeout(
    () => releaseClipboardImportSession(sessionId),
    CLIPBOARD_IMPORT_TTL_MS,
  );
  if (typeof timer.unref === 'function') timer.unref();
  clipboardImportSessions.set(sessionId, { timer, files: collected.files });
  return {
    ok: true,
    snapshot: {
      sessionId,
      operation: list.operation,
      signature: fileListSignature(list.operation, list.paths),
      entries: collected.entries,
      problems: collected.problems,
    },
  };
});

ipcMain.handle('clipboard:read-file-import-chunk', async (event, request) => {
  if (!isShellSender(event)) throw new Error('Not allowed.');
  if (request === null || typeof request !== 'object') {
    throw new Error('Invalid clipboard read request.');
  }
  const { sessionId, entryId, offset, length } = request;
  if (
    typeof sessionId !== 'string' ||
    typeof entryId !== 'string' ||
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length <= 0 ||
    length > MAX_CLIPBOARD_CHUNK_BYTES
  ) {
    throw new Error('Invalid clipboard read request.');
  }
  const session = clipboardImportSessions.get(sessionId);
  const file = session?.files.get(entryId);
  if (!session || !file) {
    throw new Error('The clipboard file is no longer available.');
  }
  if (offset + length > file.size) {
    throw new Error('Invalid clipboard read request.');
  }
  return readClipboardImportFileChunk(file.path, offset, length);
});

ipcMain.handle('clipboard:release-file-import', (event, sessionId) => {
  if (!isShellSender(event) || typeof sessionId !== 'string') return false;
  return releaseClipboardImportSession(sessionId);
});

ipcMain.handle('clipboard:write-files', async (event, request) => {
  if (!isShellSender(event)) return { ok: false, reason: 'forbidden' };
  if (request === null || typeof request !== 'object' || !Array.isArray(request.paths)) {
    return { ok: false, reason: 'invalid-request' };
  }
  const paths = request.paths;
  if (paths.length === 0 || paths.length > MAX_IMPORT_PATHS) {
    return { ok: false, reason: paths.length === 0 ? 'empty' : 'too-many-paths' };
  }
  let totalPathBytes = 0;
  for (const filePath of paths) {
    if (typeof filePath !== 'string' || filePath === '' || !path.isAbsolute(filePath)) {
      return { ok: false, reason: 'invalid-path' };
    }
    totalPathBytes += Buffer.byteLength(filePath, 'utf8');
    if (totalPathBytes > MAX_CLIPBOARD_WRITE_PATH_BYTES) {
      return { ok: false, reason: 'paths-too-long' };
    }
    try {
      await fs.promises.stat(filePath);
    } catch {
      return { ok: false, reason: 'not-found' };
    }
  }
  const result = await writeClipboardFiles(paths, {
    platform: process.platform,
    desktop: process.env.XDG_CURRENT_DESKTOP,
    writeBuffer: (format, buffer) => clipboard.writeBuffer(format, buffer),
    runProcess: runClipboardProcess,
    powershellPath: windowsPowerShellPath(),
    env: process.env,
  });
  if (!result.ok) return result;
  return { ok: true, signature: fileListSignature('copy', paths) };
});
ipcMain.handle('dialog:pick-directory', async (event, options = {}) => {
  if (!isShellSender(event) || !win || win.isDestroyed()) return null;
  const defaultPath = typeof options?.defaultPath === 'string' ? options.defaultPath : undefined;
  const title = typeof options?.title === 'string' ? options.title : 'Add a project';
  const buttonLabel = typeof options?.buttonLabel === 'string' ? options.buttonLabel : 'Add project';
  const result = await dialog.showOpenDialog(win, {
    title,
    buttonLabel,
    properties: ['openDirectory', 'createDirectory'],
    ...(defaultPath ? { defaultPath } : {}),
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    roundedCorners: true,
    title: 'iCode',
    ...(process.platform === 'linux'
      ? { transparent: true, backgroundColor: '#00000000' }
      : { backgroundColor: '#121715' }),
    ...(IS_MAC
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 14 } }
      : { frame: false }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: true,
    },
  });

  if (!IS_MAC) {
    win.setAutoHideMenuBar(true);
    win.setMenuBarVisibility(false);
  }

  win.once('ready-to-show', () => {
    win.show();
    if (OPEN_DEVTOOLS) win.webContents.openDevTools({ mode: 'detach' });
  });

  win.on('maximize', () => win.webContents.send('window:maximized', true));
  win.on('unmaximize', () => win.webContents.send('window:maximized', false));

  win.on('closed', () => {
    previewOrigins.clear();
    clearClipboardImportSessions();
    win = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) previewOrigins.clear();
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (
      url === LOAD_URL ||
      url.startsWith(`${LOAD_URL}/`) ||
      url.startsWith(`${APP_ORIGIN}/`) ||
      url.startsWith('data:') ||
      url.startsWith('file:')
    ) {
      return;
    }
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });

  win.webContents.on('console-message', (event) => {
    log('renderer console', {
      level: event.level,
      message: event.message,
      line: event.lineNumber,
      source: event.sourceId,
    });
  });

  win.webContents.on('render-process-gone', (event, details) => {
    log('render-process-gone', details);
    showError('The renderer process exited', details);
  });

  win.webContents.on('unresponsive', () => log('renderer unresponsive'));

  win.webContents.on('did-fail-load', (event, code, description, url, isMainFrame) => {
    if (!isMainFrame) return;
    if (url.startsWith('data:') || url.startsWith('file:')) return;
    log('did-fail-load', { code, description, url });
    showError('The workbench could not be loaded', { code, description, url });
  });

  win.webContents.on('did-finish-load', () => {
    const loaded = win.webContents.getURL();
    log('did-finish-load', loaded);
    if (loaded === LOAD_URL || loaded.startsWith(`${LOAD_URL}/`) || loaded.startsWith(`${APP_ORIGIN}/`)) {
      errorShown = false;
    }
    if (SMOKE) void captureAndQuit();
  });

  log('loading', LOAD_URL);
  win.loadURL(LOAD_URL).catch((error) => {
    log('loadURL failed', error.message);
    showError('The workbench could not be loaded', { message: error.message, url: LOAD_URL });
  });
}

async function captureAndQuit() {
  if (smokeDone) return;
  smokeDone = true;
  const delay = Number(process.env.ICODE_SMOKE_DELAY || 1500);
  await new Promise((resolve) => setTimeout(resolve, Number.isFinite(delay) ? delay : 1500));
  try {
    if (win && !win.isDestroyed()) {
      const image = await win.webContents.capturePage();
      fs.writeFileSync(SCREENSHOT, image.toPNG());
      log('screenshot', SCREENSHOT);
    }
  } catch (error) {
    log('screenshot failed', error.message);
  }
  app.quit();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function installMenu() {
  // Only macOS needs an application menu. On Windows and Linux the menu bar is
  // hidden, and role accelerators (Ctrl+C/V/A/Z, Ctrl+W, Ctrl+R, ...) are handled
  // by the main process before the renderer sees the keydown. That steals the
  // terminal's control chords from xterm: Ctrl+V never reaches the PTY, so a
  // harness like Claude Code cannot read a clipboard image, and Ctrl+C cannot
  // interrupt. Chromium still provides copy/paste in editable fields without
  // menu accelerators.
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.on('web-contents-created', (event, contents) => {
    installWebContentsGuard(contents);
  });

  app.on('before-quit', () => {
    appQuitting = true;
    cleanupDownloadTempDirs();
    stopHost();
    stopEmbeddedRuntime();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.whenReady().then(async () => {
    log('shell starting', {
      app: APP_NAME,
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      loadURL: LOAD_URL,
      embedded: EMBEDDED,
      webURL: WEB_URL,
      theme: THEME || nativeTheme.themeSource,
      hostBin: HOST_BIN || null,
      logDir: app.getPath('logs'),
    });
    if (THEME === 'dark' || THEME === 'light') nativeTheme.themeSource = THEME;
    installMenu();
    if (EMBEDDED) {
      registerAppProtocol();
      configurePreviewSession();
      registerPreviewProtocol();
      try {
        await startEmbeddedRuntime();
        session.defaultSession.setCertificateVerifyProc((request, callback) => {
          try {
            if (
              request.hostname === '127.0.0.1' &&
              embeddedRuntime.certFingerprint.length > 0 &&
              new crypto.X509Certificate(request.certificate.data).fingerprint256 === embeddedRuntime.certFingerprint
            ) {
              callback(0);
              return;
            }
          } catch {
            // Fall through to Chromium's verification.
          }
          callback(-3);
        });
      } catch (error) {
        runtimeError = error;
        log('embedded runtime failed', error.message);
      }
    } else {
      startHost();
    }
    createWindow();
    if (UPDATE_E2E && UPDATE_E2E_TARGET && app.getVersion() === UPDATE_E2E_TARGET) {
      writeUpdateE2EResult(app.getVersion());
      setTimeout(() => app.quit(), 1000);
    }
    if (runtimeError) {
      showError('The local runtime failed to start', { message: runtimeError.message });
    }
    setupUpdates();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}
