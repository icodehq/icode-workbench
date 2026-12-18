'use strict';

/**
 * Manages user-selected WSL distros as iCode hosts.
 *
 * The desktop shell owns one `icodelet wsl-bridge` child per configured distro.
 * Config lives in the fixed profile; bridge identities live under
 * `wsl-guest-hosts/<safeDistro>/host.json` (managed by the Go bridge).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

const CONFIG_VERSION = 1;
const CONFIG_FILE = 'wsl-hosts.json';
const HOSTS_DIR = 'wsl-guest-hosts';
const TOKEN_TTL_SECONDS = 900;
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30000;
const GUEST_BINARIES = ['icodelet-linux-amd64', 'icodelet-linux-arm64'];
const MAX_STDERR = 16 * 1024;

function emptySnapshot(supported = false) {
  return {
    supported,
    guestAvailable: false,
    error: null,
    distros: [],
    hosts: [],
  };
}

// Must match safeDistroName in server/internal/wslbridge/util.go.
function safeDistroName(name) {
  let base = String(name).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '');
  if (base === '') base = 'distro';
  const bytes = Buffer.from(base, 'utf8');
  if (bytes.length > 40) {
    base = bytes.subarray(0, 40).toString('utf8').replace(/\uFFFD+$/g, '');
  }
  const digest = crypto.createHash('sha256').update(String(name), 'utf8').digest('hex');
  return `${base}-${digest.slice(0, 8)}`;
}

function configPath(profileDir) {
  return path.join(profileDir, CONFIG_FILE);
}

function identityPath(profileDir, safeName) {
  return path.join(profileDir, HOSTS_DIR, safeName, 'host.json');
}

function readIdentity(profileDir, safeName) {
  if (!safeName) return null;
  try {
    const value = JSON.parse(fs.readFileSync(identityPath(profileDir, safeName), 'utf8'));
    if (value && typeof value.hostId === 'string' && typeof value.hostToken === 'string' && value.hostId !== '') {
      return {
        hostId: value.hostId,
        name: typeof value.name === 'string' && value.name.trim() !== '' ? value.name.trim() : '',
      };
    }
  } catch {
    // Missing or malformed identity: treat as not enrolled.
  }
  return null;
}

function cleanBridgeError(value) {
  return String(value || '').trim().replace(/^icodelet:\s*/u, '');
}

function appendStderr(current, chunk) {
  const next = current + chunk;
  return next.length > MAX_STDERR ? next.slice(-MAX_STDERR) : next;
}

function lastErrorLine(raw) {
  const lines = String(raw || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    const msg = /msg="([^"]*)"/u.exec(line);
    if (msg && /\blevel=(ERROR|WARN)\b/u.test(line)) {
      const err = /error="([^"]*)"/u.exec(line);
      return err ? `${msg[1]}: ${err[1]}` : msg[1];
    }
    if (/^(icodelet:|wslbridge:|spawn )/u.test(line)) return line;
  }
  return lines.length > 0 ? lines[lines.length - 1] : '';
}

function isFatalError(message) {
  return /(WSL distribution .* not found|no WSL distributions|permanent error|HTTP 401|HTTP 403|guest binaries are not packaged|guest binary .*no such file|unsupported)/iu.test(message);
}

function isUtilityDistro(name) {
  return /^(docker-desktop|podman)/iu.test(String(name).trim());
}

function normalizeDistros(input) {
  const raw = Array.isArray(input)
    ? input
    : input && Array.isArray(input.distros)
      ? input.distros
      : [];
  const seen = new Set();
  const result = [];
  for (const item of raw) {
    if (!item || typeof item.name !== 'string' || item.name.trim() === '') continue;
    const name = item.name.trim();
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      name,
      state: typeof item.state === 'string' ? item.state : '',
      version: Number.isInteger(item.version) ? item.version : 0,
      default: item.default === true,
      safeName: typeof item.safeName === 'string' && item.safeName !== '' ? item.safeName : safeDistroName(name),
    });
  }
  return result;
}

function parseConfig(raw) {
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object' || !Array.isArray(value.hosts)) {
    throw new Error('invalid WSL hosts config');
  }
  const seen = new Set();
  const hosts = [];
  for (const item of value.hosts) {
    if (!item || typeof item.distro !== 'string' || item.distro.trim() === '') continue;
    const distro = item.distro.trim();
    const key = distro.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    hosts.push({
      distro,
      safeName: typeof item.safeName === 'string' && item.safeName !== ''
        ? item.safeName
        : safeDistroName(distro),
      autoAdded: item.autoAdded === true,
    });
  }
  return { version: CONFIG_VERSION, hosts };
}

function readConfigFile(profileDir) {
  let raw;
  try {
    raw = fs.readFileSync(configPath(profileDir), 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    return parseConfig(raw);
  } catch {
    return { version: CONFIG_VERSION, hosts: [] };
  }
}

function writeConfigFile(profileDir, config) {
  fs.mkdirSync(profileDir, { recursive: true });
  const file = configPath(profileDir);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function createWSLManager(options = {}) {
  const platform = options.platform || process.platform;
  const profileDir = options.profileDir;
  const runtimeHost = options.runtimeHost;
  const guestDir = options.guestDir;
  const scope = options.scope || '';
  const legacyDB = options.legacyDB || '';
  const log = options.log || (() => {});
  const api = options.api || {};
  const onChange = options.onChange || (() => {});
  const spawnImpl = options.spawn || spawn;
  const execFileImpl = options.execFile || execFile;
  const listDistrosImpl = options.listDistros || null;
  const retryBaseMs = options.retryBaseMs || RETRY_BASE_MS;
  const retryMaxMs = options.retryMaxMs || RETRY_MAX_MS;
  const stableMs = options.stableMs || 60000;

  let disposed = false;
  let started = false;
  let distros = [];
  let distrosError = null;
  let config = { version: CONFIG_VERSION, hosts: [] };
  let configLoaded = false;
  const entries = new Map();

  function supported() {
    return platform === 'win32';
  }

  function guestAvailable() {
    if (!guestDir) return false;
    return GUEST_BINARIES.some((name) => {
      try {
        return fs.statSync(path.join(guestDir, name)).isFile();
      } catch {
        return false;
      }
    });
  }

  function configKey(distro) {
    return String(distro).trim().toLowerCase();
  }

  function entryForHost(host) {
    const key = configKey(host.distro);
    let entry = entries.get(key);
    if (entry === undefined) {
      entry = {
        distro: host.distro,
        safeName: host.safeName,
        autoAdded: Boolean(host.autoAdded),
        child: null,
        phase: 'stopped',
        error: null,
        retryAttempt: 0,
        retryTimer: null,
        stableTimer: null,
        stopping: false,
        lastStderr: '',
      };
      entries.set(key, entry);
    } else {
      entry.autoAdded = Boolean(host.autoAdded);
      if (host.safeName) entry.safeName = host.safeName;
    }
    return entry;
  }

  function applyConfig(loaded) {
    config = loaded;
    configLoaded = true;
    // Refresh safe names from the live distro list.
    let changed = false;
    for (const host of config.hosts) {
      const match = distros.find((entry) => entry.name.toLowerCase() === host.distro.toLowerCase());
      if (match && match.safeName !== host.safeName) {
        host.safeName = match.safeName;
        changed = true;
      }
    }
    // Drop entries that were removed from config.
    for (const [key, entry] of entries) {
      if (!config.hosts.some((host) => configKey(host.distro) === key)) {
        stopEntry(entry);
        entries.delete(key);
      }
    }
    for (const host of config.hosts) entryForHost(host);
    if (changed) saveConfig();
  }

  function hydrateConfig() {
    if (configLoaded) return;
    try {
      const loaded = readConfigFile(profileDir);
      if (loaded !== null) applyConfig(loaded);
    } catch (error) {
      log('wsl config read failed', error.message);
    }
  }

  function saveConfig() {
    try {
      writeConfigFile(profileDir, config);
    } catch (error) {
      log('wsl config save failed', error.message);
    }
  }

  function ensureConfig() {
    let loaded = null;
    try {
      loaded = readConfigFile(profileDir);
    } catch (error) {
      log('wsl config read failed', error.message);
      loaded = { version: CONFIG_VERSION, hosts: [] };
    }
    if (loaded !== null) {
      applyConfig(loaded);
      return;
    }
    // No config yet: adopt identities enrolled by the old automatic bridge.
    const seeded = { version: CONFIG_VERSION, hosts: [] };
    for (const distro of distros) {
      if (readIdentity(profileDir, distro.safeName) !== null) {
        seeded.hosts.push({ distro: distro.name, safeName: distro.safeName, autoAdded: true });
      }
    }
    if (seeded.hosts.length === 0) {
      const normal = distros.filter((entry) => !isUtilityDistro(entry.name));
      if (normal.length === 1) {
        const distro = normal[0];
        seeded.hosts.push({ distro: distro.name, safeName: distro.safeName, autoAdded: true });
      }
    }
    if (seeded.hosts.length > 0) {
      writeConfigFile(profileDir, seeded);
      applyConfig(seeded);
      log('wsl hosts seeded', { hosts: seeded.hosts.map((host) => host.distro) });
    } else {
      config = { version: CONFIG_VERSION, hosts: [] };
      configLoaded = true;
    }
  }

  async function listDistros() {
    if (listDistrosImpl) {
      return listDistrosImpl();
    }
    return new Promise((resolve, reject) => {
      execFileImpl(
        runtimeHost,
        ['wsl-list', '--json'],
        { encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) {
            const detail = cleanBridgeError(String(stderr || '').trim().split(/\r?\n/).filter(Boolean).pop() || error.message);
            reject(new Error(detail || 'WSL is unavailable'));
            return;
          }
          try {
            resolve(JSON.parse(String(stdout || '')));
          } catch {
            reject(new Error('WSL distributions could not be read'));
          }
        },
      );
    });
  }

  async function refreshDistros() {
    if (!supported()) {
      distros = [];
      distrosError = null;
      return false;
    }
    try {
      const result = await listDistros();
      distros = normalizeDistros(result);
      distrosError = null;
      return true;
    } catch (error) {
      distrosError = error instanceof Error ? error.message : String(error);
      log('wsl distro list failed', distrosError);
      return false;
    }
  }

  function clearTimers(entry) {
    if (entry.retryTimer !== null) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
    if (entry.stableTimer !== null) {
      clearTimeout(entry.stableTimer);
      entry.stableTimer = null;
    }
  }

  function killChild(entry) {
    clearTimers(entry);
    const child = entry.child;
    entry.child = null;
    if (child) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Already exited.
      }
    }
  }

  function stopEntry(entry) {
    entry.stopping = true;
    killChild(entry);
    entry.phase = 'stopped';
    entry.error = null;
  }

  function scheduleRetry(entry, message) {
    if (disposed || entry.stopping) return;
    entry.phase = 'retrying';
    entry.error = message || 'WSL bridge stopped';
    const delay = Math.min(retryMaxMs, retryBaseMs * (2 ** Math.min(entry.retryAttempt, 5)));
    entry.retryAttempt += 1;
    if (entry.retryTimer !== null) clearTimeout(entry.retryTimer);
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null;
      if (disposed || entry.stopping) return;
      void startBridge(entry);
    }, delay);
    onChange();
  }

  function handleChildExit(entry, child, code, signal, spawnError) {
    if (entry.child !== child) return;
    entry.child = null;
    clearTimers(entry);
    if (disposed || entry.stopping) {
      entry.phase = 'stopped';
      entry.error = null;
      onChange();
      return;
    }
    const raw = entry.lastStderr;
    const message = cleanBridgeError(
      spawnError
        || lastErrorLine(raw)
        || (code !== null && code !== undefined
          ? `WSL bridge exited with code ${code}`
          : 'WSL bridge exited'),
    );
    log(`runtime:wsl:${entry.distro} exited`, { code, signal, error: message });
    if (isFatalError(message)) {
      entry.phase = 'error';
      entry.error = message;
      onChange();
      return;
    }
    scheduleRetry(entry, message);
  }

  async function startBridge(entry) {
    if (disposed || entry.stopping || entry.child !== null) return;
    clearTimers(entry);
    if (!supported()) return;
    if (!runtimeHost) {
      entry.phase = 'error';
      entry.error = 'The iCode host runtime is missing.';
      onChange();
      return;
    }
    if (!guestAvailable()) {
      entry.phase = 'error';
      entry.error = 'WSL guest binaries are not packaged; reinstall iCode.';
      onChange();
      return;
    }
    const endpoint = typeof api.endpoint === 'function' ? api.endpoint() : null;
    if (!endpoint || !endpoint.apiURL || !endpoint.caPath) {
      entry.phase = 'error';
      entry.error = 'The local API is not ready.';
      onChange();
      return;
    }
    entry.lastStderr = '';
    entry.phase = 'starting';
    entry.error = null;
    let token = '';
    if (readIdentity(profileDir, entry.safeName) === null) {
      try {
        if (typeof api.mintToken !== 'function') throw new Error('enrollment is unavailable');
        token = await api.mintToken(`wsl bridge: ${entry.distro}`.slice(0, 80), TOKEN_TTL_SECONDS);
        if (typeof token !== 'string' || token === '') throw new Error('enrollment token was empty');
      } catch (error) {
        scheduleRetry(entry, `Could not create an enrollment token: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
    if (disposed || entry.stopping || entry.child !== null) return;

    const args = [
      'wsl-bridge',
      '--api', endpoint.apiURL,
      '--api-ca', endpoint.caPath,
      '--data-root', path.join(profileDir, HOSTS_DIR),
      '--guest-dir', guestDir,
      '--profile-dir', profileDir,
      '--scope', scope,
      '--distro', entry.distro,
    ];
    if (legacyDB && fs.existsSync(legacyDB)) args.push('--legacy-db', legacyDB);
    const env = { ...process.env };
    if (token !== '') env.ICODE_ENROLL_TOKEN = token;
    else delete env.ICODE_ENROLL_TOKEN;

    let child;
    try {
      child = spawnImpl(runtimeHost, args, {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      scheduleRetry(entry, error instanceof Error ? error.message : String(error));
      return;
    }
    entry.child = child;
    const logName = `runtime:wsl:${entry.distro}`;
    child.stdout?.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text !== '') log(`[${logName}]`, text);
    });
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      if (text.trim() !== '') {
        log(`[${logName}:err]`, text.trim());
        entry.lastStderr = appendStderr(entry.lastStderr, text);
      }
    });
    child.on('error', (error) => {
      handleChildExit(entry, child, null, null, error && error.message ? error.message : 'WSL bridge failed to start');
    });
    child.on('exit', (code, signal) => {
      handleChildExit(entry, child, code, signal, null);
    });
    entry.stableTimer = setTimeout(() => {
      entry.stableTimer = null;
      if (entry.child === child) entry.retryAttempt = 0;
    }, stableMs);
    log(`${logName} starting`, { distro: entry.distro });
    onChange();
  }

  function findEntry(distro) {
    const key = configKey(distro);
    return entries.get(key) || null;
  }

  async function startConfigured() {
    const pending = [];
    for (const entry of entries.values()) {
      if (entry.child === null && !entry.stopping && entry.phase === 'stopped') {
        pending.push(startBridge(entry));
      }
    }
    await Promise.all(pending);
  }

  async function snapshot() {
    if (!supported()) return emptySnapshot(false);
    hydrateConfig();
    let hostRows = [];
    if (typeof api.listHosts === 'function') {
      try {
        const result = await api.listHosts();
        hostRows = Array.isArray(result) ? result : [];
      } catch {
        hostRows = [];
      }
    }
    const byId = new Map();
    for (const row of hostRows) {
      if (row && typeof row.id === 'string') byId.set(row.id, row);
    }
    const hosts = [];
    for (const entry of entries.values()) {
      const identity = readIdentity(profileDir, entry.safeName);
      const hostId = identity ? identity.hostId : null;
      const row = hostId ? byId.get(hostId) : null;
      const online = Boolean(row && row.online === true);
      let bridge = entry.phase;
      if (online) bridge = 'running';
      hosts.push({
        distro: entry.distro,
        name: (row && typeof row.name === 'string' && row.name) || (identity && identity.name) || `${entry.distro} (WSL)`,
        hostId,
        online,
        bridge,
        error: entry.error,
        autoAdded: entry.autoAdded,
      });
    }
    return {
      supported: true,
      guestAvailable: guestAvailable(),
      error: distrosError,
      distros: distros.map((distro) => ({
        name: distro.name,
        state: distro.state,
        version: distro.version,
        default: distro.default,
      })),
      hosts,
    };
  }

  async function start() {
    if (started || disposed) return;
    started = true;
    if (!supported()) return;
    await refreshDistros();
    if (disposed) return;
    ensureConfig();
    await startConfigured();
    if (!disposed) onChange();
  }

  async function refresh() {
    if (!supported() || disposed) return snapshot();
    await refreshDistros();
    if (disposed) return snapshot();
    ensureConfig();
    await startConfigured();
    if (!disposed) onChange();
    return snapshot();
  }

  async function add(distro) {
    if (!supported()) throw new Error('WSL is only available on Windows.');
    const requested = typeof distro === 'string' ? distro.trim() : '';
    if (requested === '') throw new Error('Choose a WSL distribution.');
    if (!guestAvailable()) throw new Error('WSL guest binaries are not packaged; reinstall iCode.');
    const listed = await refreshDistros();
    if (!listed) throw new Error(distrosError || 'WSL is unavailable.');
    const match = distros.find((entry) => entry.name.toLowerCase() === requested.toLowerCase());
    if (!match) throw new Error(`WSL distribution "${requested}" was not found.`);
    if (!configLoaded) ensureConfig();
    // Reload config if another instance changed it since startup.
    if (configLoaded) {
      const loaded = readConfigFile(profileDir);
      if (loaded !== null) applyConfig(loaded);
    }
    const existing = findEntry(match.name);
    if (existing !== null) {
      if (existing.child === null && existing.phase !== 'error') await startBridge(existing);
      return snapshot();
    }
    const host = { distro: match.name, safeName: match.safeName, autoAdded: false };
    config.hosts.push(host);
    saveConfig();
    const entry = entryForHost(host);
    log('wsl host added', { distro: entry.distro });
    await startBridge(entry);
    onChange();
    return snapshot();
  }

  async function remove(distro) {
    hydrateConfig();
    const entry = findEntry(distro);
    if (entry === null) return snapshot();
    const identity = readIdentity(profileDir, entry.safeName);
    entry.stopping = true;
    killChild(entry);
    if (identity !== null && typeof api.revokeHost === 'function') {
      try {
        await api.revokeHost(identity.hostId);
      } catch (error) {
        const message = cleanBridgeError(error instanceof Error ? error.message : String(error));
        entry.stopping = false;
        entry.retryAttempt = 0;
        entry.phase = 'stopped';
        await startBridge(entry);
        throw new Error(`Could not remove ${entry.distro}: ${message}`);
      }
    }
    config = {
      version: CONFIG_VERSION,
      hosts: config.hosts.filter((host) => configKey(host.distro) !== configKey(entry.distro)),
    };
    saveConfig();
    entries.delete(configKey(entry.distro));
    if (entry.safeName) {
      try {
        fs.rmSync(path.join(profileDir, HOSTS_DIR, entry.safeName), { recursive: true, force: true });
      } catch {
        // Best-effort identity cleanup.
      }
    }
    log('wsl host removed', { distro: entry.distro });
    onChange();
    return snapshot();
  }

  async function retry(distro) {
    hydrateConfig();
    const entry = findEntry(distro);
    if (entry === null) throw new Error(`WSL host "${distro}" is not configured.`);
    entry.stopping = false;
    killChild(entry);
    entry.phase = 'stopped';
    entry.error = null;
    entry.retryAttempt = 0;
    await startBridge(entry);
    return snapshot();
  }

  async function removeByHostId(hostId) {
    if (typeof hostId !== 'string' || hostId === '') return false;
    hydrateConfig();
    for (const entry of entries.values()) {
      const identity = readIdentity(profileDir, entry.safeName);
      if (identity !== null && identity.hostId === hostId) {
        await remove(entry.distro);
        return true;
      }
    }
    return false;
  }

  function dispose() {
    disposed = true;
    for (const entry of entries.values()) {
      entry.stopping = true;
      killChild(entry);
    }
    entries.clear();
  }

  return {
    start,
    refresh,
    snapshot,
    add,
    remove,
    retry,
    removeByHostId,
    dispose,
    // Exposed for tests/diagnostics.
    _debug: () => ({ entries, config, distros, distrosError }),
  };
}

module.exports = {
  CONFIG_FILE,
  HOSTS_DIR,
  TOKEN_TTL_SECONDS,
  createWSLManager,
  emptySnapshot,
  isFatalError,
  isUtilityDistro,
  normalizeDistros,
  parseConfig,
  safeDistroName,
};
