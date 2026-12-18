'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  createWSLManager,
  isUtilityDistro,
  normalizeDistros,
  parseConfig,
  safeDistroName,
} = require('./wsl-manager.cjs');

function tick(ms = 10) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

function makeDistro(name, extra = {}) {
  return {
    name,
    state: 'Running',
    version: 2,
    default: false,
    safeName: safeDistroName(name),
    ...extra,
  };
}

function createRig(t, initialDistros = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icode-wsl-manager-'));
  const profileDir = path.join(dir, 'profile');
  const guestDir = path.join(dir, 'guest');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(guestDir, { recursive: true });
  fs.writeFileSync(path.join(guestDir, 'icodelet-linux-amd64'), 'linux guest');
  const spawnCalls = [];
  const children = [];
  const revoked = [];
  let tokenCounter = 0;
  let distros = initialDistros;
  let hostRows = [];
  const manager = createWSLManager({
    platform: 'win32',
    profileDir,
    runtimeHost: path.join(dir, 'icodelet.exe'),
    guestDir,
    scope: 'abcdef012345',
    legacyDB: path.join(profileDir, 'icode.sqlite'),
    log: () => {},
    retryBaseMs: 5,
    retryMaxMs: 20,
    stableMs: 10000,
    listDistros: async () => ({ distros }),
    spawn: (binary, args, options) => {
      const child = fakeChild();
      spawnCalls.push({ binary, args, options, child });
      children.push(child);
      return child;
    },
    api: {
      endpoint: () => ({ apiURL: 'https://127.0.0.1:4567', caPath: path.join(profileDir, 'tls', 'ca.pem') }),
      mintToken: async () => `tok-${++tokenCounter}`,
      listHosts: async () => hostRows,
      revokeHost: async (hostId) => { revoked.push(hostId); },
    },
  });
  t.after(() => {
    manager.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    profileDir,
    guestDir,
    manager,
    spawnCalls,
    children,
    revoked,
    setDistros(next) { distros = next; },
    setHosts(next) { hostRows = next; },
    writeIdentity(name, hostId = 'hst_1', hostName = `${name} (WSL)`) {
      const dir = path.join(profileDir, 'wsl-guest-hosts', safeDistroName(name));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'host.json'), JSON.stringify({
        version: 1,
        apiUrl: 'https://127.0.0.1:4567',
        hostId,
        hostToken: 'host-token',
        name: hostName,
      }));
    },
  };
}

test('single distro is added automatically and bridged', async (t) => {
  const rig = createRig(t, [makeDistro('Ubuntu-26.04', { default: true })]);
  await rig.manager.start();
  assert.equal(rig.spawnCalls.length, 1);
  const call = rig.spawnCalls[0];
  assert.deepEqual(call.args.slice(0, 1), ['wsl-bridge']);
  const distroIndex = call.args.indexOf('--distro');
  assert.equal(call.args[distroIndex + 1], 'Ubuntu-26.04');
  assert.equal(call.options.env.ICODE_ENROLL_TOKEN, 'tok-1');
  const config = JSON.parse(fs.readFileSync(path.join(rig.profileDir, 'wsl-hosts.json'), 'utf8'));
  assert.deepEqual(config.hosts, [{
    distro: 'Ubuntu-26.04',
    safeName: safeDistroName('Ubuntu-26.04'),
    autoAdded: true,
  }]);

  rig.writeIdentity('Ubuntu-26.04', 'hst_wsl', 'Ubuntu-26.04 (WSL)');
  rig.setHosts([{ id: 'hst_wsl', name: 'Ubuntu-26.04 (WSL)', online: true }]);
  const shot = await rig.manager.snapshot();
  assert.equal(shot.hosts[0].online, true);
  assert.equal(shot.hosts[0].bridge, 'running');
  assert.equal(shot.hosts[0].hostId, 'hst_wsl');
  assert.equal(shot.hosts[0].name, 'Ubuntu-26.04 (WSL)');
});

test('multiple distros are not guessed; the user adds one', async (t) => {
  const rig = createRig(t, [makeDistro('Ubuntu-22.04'), makeDistro('Debian')]);
  await rig.manager.start();
  assert.equal(rig.spawnCalls.length, 0);
  assert.equal(fs.existsSync(path.join(rig.profileDir, 'wsl-hosts.json')), false);
  const before = await rig.manager.snapshot();
  assert.equal(before.hosts.length, 0);
  assert.equal(before.distros.length, 2);

  await rig.manager.add('debian');
  assert.equal(rig.spawnCalls.length, 1);
  assert.equal(rig.spawnCalls[0].args[rig.spawnCalls[0].args.indexOf('--distro') + 1], 'Debian');
  const after = await rig.manager.snapshot();
  assert.equal(after.hosts.length, 1);
  assert.equal(after.hosts[0].distro, 'Debian');
  await rig.manager.add('Debian');
  assert.equal(rig.spawnCalls.length, 1, 'adding the same distro is idempotent');
});

test('existing bridge identities are adopted when config is missing', async (t) => {
  const rig = createRig(t, [makeDistro('Ubuntu-22.04'), makeDistro('Debian')]);
  rig.writeIdentity('Debian', 'hst_debian', 'Debian (WSL)');
  await rig.manager.start();
  assert.equal(rig.spawnCalls.length, 1);
  const config = JSON.parse(fs.readFileSync(path.join(rig.profileDir, 'wsl-hosts.json'), 'utf8'));
  assert.deepEqual(config.hosts.map((host) => host.distro), ['Debian']);
  assert.equal(config.hosts[0].autoAdded, true);
});

test('removing a host stops the bridge, revokes the host and deletes its identity', async (t) => {
  const rig = createRig(t, [makeDistro('Ubuntu-26.04', { default: true })]);
  await rig.manager.start();
  rig.writeIdentity('Ubuntu-26.04', 'hst_wsl');
  rig.setHosts([{ id: 'hst_wsl', name: 'Ubuntu-26.04 (WSL)', online: true }]);
  const child = rig.spawnCalls[0].child;
  await rig.manager.remove('Ubuntu-26.04');
  assert.equal(child.killed, true);
  assert.deepEqual(rig.revoked, ['hst_wsl']);
  const config = JSON.parse(fs.readFileSync(path.join(rig.profileDir, 'wsl-hosts.json'), 'utf8'));
  assert.deepEqual(config.hosts, []);
  assert.equal(fs.existsSync(path.join(rig.profileDir, 'wsl-guest-hosts', safeDistroName('Ubuntu-26.04'))), false);
  const shot = await rig.manager.snapshot();
  assert.equal(shot.hosts.length, 0);
});

test('removeByHostId finds the managed distro and reports misses', async (t) => {
  const rig = createRig(t, [makeDistro('Ubuntu-26.04', { default: true })]);
  await rig.manager.start();
  rig.writeIdentity('Ubuntu-26.04', 'hst_wsl');
  assert.equal(await rig.manager.removeByHostId('hst_other'), false);
  assert.equal(await rig.manager.removeByHostId('hst_wsl'), true);
  assert.deepEqual(rig.revoked, ['hst_wsl']);
});

test('a failed revoke keeps the host configured and surfaces the error', async (t) => {
  const rig = createRig(t, [makeDistro('Ubuntu-26.04', { default: true })]);
  rig.manager.dispose();
  const dir = rig.dir;
  const profileDir = rig.profileDir;
  const guestDir = rig.guestDir;
  const spawnCalls = [];
  const manager = createWSLManager({
    platform: 'win32',
    profileDir,
    runtimeHost: path.join(dir, 'icodelet.exe'),
    guestDir,
    scope: 'abcdef012345',
    log: () => {},
    retryBaseMs: 5,
    listDistros: async () => ({ distros: [makeDistro('Ubuntu-26.04', { default: true })] }),
    spawn: () => {
      const child = fakeChild();
      spawnCalls.push(child);
      return child;
    },
    api: {
      endpoint: () => ({ apiURL: 'https://127.0.0.1:4567', caPath: path.join(profileDir, 'tls', 'ca.pem') }),
      mintToken: async () => 'tok',
      listHosts: async () => [],
      revokeHost: async () => { throw new Error('api offline') },
    },
  });
  t.after(() => {
    manager.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await manager.start();
  const idDir = path.join(profileDir, 'wsl-guest-hosts', safeDistroName('Ubuntu-26.04'));
  fs.mkdirSync(idDir, { recursive: true });
  fs.writeFileSync(path.join(idDir, 'host.json'), JSON.stringify({
    version: 1, apiUrl: 'https://127.0.0.1:4567', hostId: 'hst_wsl', hostToken: 't', name: 'Ubuntu-26.04 (WSL)',
  }));
  await assert.rejects(() => manager.remove('Ubuntu-26.04'), /api offline/);
  const config = JSON.parse(fs.readFileSync(path.join(profileDir, 'wsl-hosts.json'), 'utf8'));
  assert.equal(config.hosts.length, 1);
  assert.equal(fs.existsSync(path.join(idDir, 'host.json')), true);
  assert.equal(spawnCalls.length, 2, 'the bridge is restarted after a failed revoke');
});

test('fatal bridge errors stop retrying and surface the error', async (t) => {
  const rig = createRig(t, [makeDistro('Ubuntu-26.04', { default: true })]);
  await rig.manager.start();
  const child = rig.spawnCalls[0].child;
  child.stderr.emit('data', Buffer.from('icodelet: wslbridge: WSL distribution "Ubuntu-26.04" not found\n'));
  child.emit('exit', 1, null);
  await tick(1);
  const shot = await rig.manager.snapshot();
  assert.equal(shot.hosts[0].bridge, 'error');
  assert.match(shot.hosts[0].error, /not found/);
  await tick(40);
  assert.equal(rig.spawnCalls.length, 1);
});

test('transient bridge exits retry with a fresh enrollment token', async (t) => {
  const rig = createRig(t, [makeDistro('Ubuntu-26.04', { default: true })]);
  await rig.manager.start();
  const child = rig.spawnCalls[0].child;
  child.stderr.emit('data', Buffer.from('icodelet: wslbridge: start guest: exit status 1\n'));
  child.emit('exit', 1, null);
  await tick(30);
  assert.equal(rig.spawnCalls.length, 2);
  assert.equal(rig.spawnCalls[1].options.env.ICODE_ENROLL_TOKEN, 'tok-2');
});

test('retry restarts a failed bridge and re-enrollment is skipped when identity exists', async (t) => {
  const rig = createRig(t, [makeDistro('Ubuntu-26.04', { default: true })]);
  await rig.manager.start();
  rig.writeIdentity('Ubuntu-26.04', 'hst_wsl');
  const first = rig.spawnCalls[0].child;
  first.stderr.emit('data', Buffer.from('icodelet: wslbridge: permanent error: connect icode-api: HTTP 401\n'));
  first.emit('exit', 1, null);
  await tick(1);
  assert.equal((await rig.manager.snapshot()).hosts[0].bridge, 'error');
  await rig.manager.retry('Ubuntu-26.04');
  assert.equal(rig.spawnCalls.length, 2);
  assert.equal(rig.spawnCalls[1].options.env.ICODE_ENROLL_TOKEN, undefined);
});

test('helper rules for config and distro selection', () => {
  assert.equal(safeDistroName('Ubuntu 22.04'), safeDistroName('Ubuntu 22.04'));
  assert.notEqual(safeDistroName('Ubuntu 22.04'), safeDistroName('Ubuntu'));
  assert.equal(isUtilityDistro('docker-desktop'), true);
  assert.equal(isUtilityDistro('docker-desktop-data'), true);
  assert.equal(isUtilityDistro('Ubuntu-26.04'), false);
  const parsed = normalizeDistros([
    { name: 'Ubuntu', state: 'Running', version: 2, default: true },
    { name: 'Ubuntu', state: 'Stopped', version: 2 },
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].safeName, safeDistroName('Ubuntu'));
  assert.deepEqual(parseConfig(JSON.stringify({
    version: 1,
    hosts: [{ distro: 'Ubuntu' }, { distro: 'ubuntu' }],
  })).hosts.map((host) => host.distro), ['Ubuntu']);
});

test('single non-utility distro is auto-added even beside Docker utility distros', async (t) => {
  const rig = createRig(t, [makeDistro('docker-desktop'), makeDistro('Ubuntu-26.04')]);
  await rig.manager.start();
  assert.equal(rig.spawnCalls.length, 1);
  assert.equal(rig.spawnCalls[0].args[rig.spawnCalls[0].args.indexOf('--distro') + 1], 'Ubuntu-26.04');
});
