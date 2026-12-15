'use strict';

// Pure helpers for the desktop preview origin. Kept outside main.cjs so the
// admission and URL mapping rules can be unit-tested without Electron.
const PREVIEW_SCHEME = 'icode-preview';
const PREVIEW_PARTITION = 'persist:icode-html-preview';
const PREVIEW_ORIGIN_KEY_PATTERN = /^p[0-9a-f]{16,64}$/;
const GRANT_URL_PATTERN = /^\/v1\/html-preview\/([0-9a-f]{32})\/(.+)$/;
const ALLOWED_PREVIEW_PROTOCOLS = new Set([
  `${PREVIEW_SCHEME}:`,
  'data:',
  'blob:',
  'about:',
  'devtools:',
]);

function isPreviewOriginKey(value) {
  return typeof value === 'string' && PREVIEW_ORIGIN_KEY_PATTERN.test(value);
}

/** Parse the relative preview URL returned by the API grant endpoint. */
function parseGrantUrl(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\u0000\r\n\\]/.test(value)) {
    return null;
  }
  const match = GRANT_URL_PATTERN.exec(value);
  if (!match) return null;
  const entryPath = match[2];
  for (const segment of entryPath.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return null;
  }
  return { grantId: match[1], entryPath };
}

function previewBindingUrl(originKey, entryPath) {
  if (!isPreviewOriginKey(originKey)) return null;
  if (typeof entryPath !== 'string' || entryPath === '' || entryPath.startsWith('/')) return null;
  return `${PREVIEW_SCHEME}://${originKey}/${entryPath}`;
}

/** Origin key for an admitted preview URL, or null for any malformed/other URL. */
function previewUrlOriginKey(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== `${PREVIEW_SCHEME}:`) return null;
    if (url.username !== '' || url.password !== '' || url.port !== '') return null;
    const key = url.hostname.toLowerCase();
    return isPreviewOriginKey(key) ? key : null;
  } catch {
    return null;
  }
}

function previewUpstreamPath(grantId, pathname, search) {
  const safePath = typeof pathname === 'string' && pathname.startsWith('/') ? pathname : '/';
  const safeSearch = typeof search === 'string' && search.startsWith('?') ? search : '';
  return `/v1/html-preview/${grantId}${safePath}${safeSearch}`;
}

function isAllowedPreviewRequestUrl(value) {
  try {
    return ALLOWED_PREVIEW_PROTOCOLS.has(new URL(value).protocol);
  } catch {
    return false;
  }
}


/**
 * Rewrite an admitted preview webview's attach parameters to the pinned,
 * sandboxed guest profile. The guest loads local HTML, so nothing from the
 * page (or a compromised shell) may choose a preload, Node, or popups.
 */
function sanitizePreviewWebviewPreferences(webPreferences, params, preloadPath) {
  if (!webPreferences || !params) return false;
  if (typeof preloadPath !== 'string' || preloadPath === '') return false;
  delete params.preload;
  delete params.preloadURL;
  delete params.allowpopups;
  delete params.nodeintegration;
  delete params.plugins;
  delete params.webpreferences;
  delete params.enableblinkfeatures;
  delete params.disableblinkfeatures;
  delete webPreferences.preloadURL;
  delete webPreferences.additionalArguments;
  webPreferences.preload = preloadPath;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.nodeIntegrationInWorker = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;
  webPreferences.allowRunningInsecureContent = false;
  webPreferences.webviewTag = false;
  webPreferences.enableBlinkFeatures = '';
  webPreferences.disableBlinkFeatures = '';
  webPreferences.spellcheck = false;
  webPreferences.partition = PREVIEW_PARTITION;
  return true;
}

module.exports = {
  PREVIEW_SCHEME,
  PREVIEW_PARTITION,
  PREVIEW_ORIGIN_KEY_PATTERN,
  isPreviewOriginKey,
  parseGrantUrl,
  previewBindingUrl,
  previewUrlOriginKey,
  previewUpstreamPath,
  isAllowedPreviewRequestUrl,
  sanitizePreviewWebviewPreferences,
};
