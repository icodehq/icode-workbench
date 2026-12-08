'use strict';

/**
 * iCode thin Electron shell — spike.
 *
 * This process owns only the native shell: window, menu, host supervision,
 * navigation policy and logging. Product UI lives in the web workbench; the
 * Go host owns the backend. Do not add business logic here.
 */

const { app, BrowserWindow, Menu, nativeTheme, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP_NAME = 'iCode Next';
const WEB_URL = process.env.ICODE_WEB_URL || 'http://127.0.0.1:5174';
const HOST_BIN = process.env.ICODE_HOST_BIN || '';
const HOST_ARGS = parseArgs(process.env.ICODE_HOST_ARGS);
const OPEN_DEVTOOLS = process.env.ICODE_DEVTOOLS === '1';
const THEME = process.env.ICODE_THEME;
const SMOKE = process.env.ICODE_SMOKE === '1';
const SCREENSHOT = process.env.ICODE_SCREENSHOT || path.join(os.tmpdir(), 'icode-shell.png');

app.setName(APP_NAME);

let win = null;
let host = null;
let logDir = null;
let errorShown = false;
let smokeDone = false;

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
      <p>Web URL: <code>${escapeHtml(WEB_URL)}</code></p>
      <p>Log: <code>${escapeHtml(logPath)}</code></p>
      <p><a href="${escapeHtml(WEB_URL)}">Retry</a></p>
    </main>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(body)}`;
}

function showError(title, detail) {
  if (!win || win.isDestroyed() || errorShown) return;
  errorShown = true;
  log('showing error page', { title, detail });
  win.loadURL(errorPage(title, detail)).catch((error) => log('error page failed', error.message));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#121715',
    title: 'iCode',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
    if (OPEN_DEVTOOLS) win.webContents.openDevTools({ mode: 'detach' });
  });

  win.on('closed', () => {
    win = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (url === WEB_URL || url.startsWith(`${WEB_URL}/`) || url.startsWith('data:') || url.startsWith('file:')) return;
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
    if (loaded === WEB_URL || loaded.startsWith(`${WEB_URL}/`)) errorShown = false;
    if (SMOKE) void captureAndQuit();
  });

  log('loading', WEB_URL);
  win.loadURL(WEB_URL).catch((error) => {
    log('loadURL failed', error.message);
    showError('The workbench could not be loaded', { message: error.message, url: WEB_URL });
  });
}

async function captureAndQuit() {
  if (smokeDone) return;
  smokeDone = true;
  await new Promise((resolve) => setTimeout(resolve, 1500));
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
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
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
    contents.on('will-attach-webview', (attachEvent) => attachEvent.preventDefault());
  });

  app.on('before-quit', stopHost);
  app.on('window-all-closed', () => {
    stopHost();
    if (process.platform !== 'darwin') app.quit();
  });

  app.whenReady().then(() => {
    log('shell starting', {
      app: APP_NAME,
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      webURL: WEB_URL,
      theme: THEME || nativeTheme.themeSource,
      hostBin: HOST_BIN || null,
      logDir: app.getPath('logs'),
    });
    if (THEME === 'dark' || THEME === 'light') nativeTheme.themeSource = THEME;
    installMenu();
    startHost();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}
