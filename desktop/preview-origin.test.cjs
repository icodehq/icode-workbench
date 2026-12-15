'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  PREVIEW_PARTITION,
  PREVIEW_SCHEME,
  isPreviewOriginKey,
  isAllowedPreviewRequestUrl,
  parseGrantUrl,
  previewBindingUrl,
  previewUpstreamPath,
  previewUrlOriginKey,
} = require('./preview-origin.cjs');

test('preview grant URLs bind to a stable custom scheme origin', () => {
  const grant = parseGrantUrl(`/v1/html-preview/${'a'.repeat(32)}/docs/index.html`);
  assert.deepEqual(grant, { grantId: 'a'.repeat(32), entryPath: 'docs/index.html' });
  assert.equal(previewBindingUrl('p0123456789abcdef', grant.entryPath),
    `${PREVIEW_SCHEME}://p0123456789abcdef/docs/index.html`);
  assert.equal(previewUpstreamPath(grant.grantId, '/shared/app.js', '?v=1'),
    `/v1/html-preview/${'a'.repeat(32)}/shared/app.js?v=1`);
  assert.equal(PREVIEW_PARTITION, 'persist:icode-html-preview');
  assert.equal(isPreviewOriginKey('p0123456789abcdef'), true);
  assert.equal(isPreviewOriginKey('evil.example'), false);
});

test('rejects malformed grant URLs and binding paths', () => {
  for (const value of [
    '', '/v1/html-preview/nothex/docs/index.html',
    `/v1/html-preview/${'a'.repeat(32)}/../secret.html`,
    `/v1/html-preview/${'a'.repeat(32)}/docs/../secret.html`,
    `/v1/html-preview/${'a'.repeat(32)}//index.html`,
    `/v1/html-preview/${'a'.repeat(32)}/docs\\index.html`,
  ]) {
    assert.equal(parseGrantUrl(value), null, value);
  }
  assert.equal(previewBindingUrl('p0123456789abcdef', '/docs/index.html'), null);
  assert.equal(previewBindingUrl('bad host', 'docs/index.html'), null);
});

test('admits only the preview origin and its own assets', () => {
  assert.equal(previewUrlOriginKey('icode-preview://p0123456789abcdef/docs/index.html'),
    'p0123456789abcdef');
  assert.equal(previewUrlOriginKey('icode-preview://evil.example/docs/index.html'), null);
  assert.equal(previewUrlOriginKey('icode://app/v1/html-preview/x'), null);
  assert.equal(previewUrlOriginKey('https://example.com/'), null);
  assert.equal(isAllowedPreviewRequestUrl('icode-preview://p0123456789abcdef/docs/app.js'), true);
  assert.equal(isAllowedPreviewRequestUrl('data:text/plain,hi'), true);
  assert.equal(isAllowedPreviewRequestUrl('blob:https://example.com/x'), true);
  assert.equal(isAllowedPreviewRequestUrl('about:blank'), true);
  assert.equal(isAllowedPreviewRequestUrl('icode://app/v1/hosts'), false);
  assert.equal(isAllowedPreviewRequestUrl('https://example.com/x'), false);
  assert.equal(isAllowedPreviewRequestUrl('http://127.0.0.1:8787/v1/hosts'), false);
  assert.equal(isAllowedPreviewRequestUrl('file:///etc/passwd'), false);
});

test('pins admitted preview webviews to the sandboxed guest profile', () => {
  const { sanitizePreviewWebviewPreferences } = require('./preview-origin.cjs');
  const webPreferences = {
    partition: PREVIEW_PARTITION,
    preloadURL: '/tmp/evil-preload.cjs',
    additionalArguments: ['--inspect'],
    nodeIntegration: true,
    sandbox: false,
    webSecurity: false,
    webviewTag: true,
  };
  const params = {
    src: 'icode-preview://p0123456789abcdef/docs/index.html',
    partition: PREVIEW_PARTITION,
    preload: '/tmp/evil.cjs',
    allowpopups: 'true',
    nodeintegration: 'true',
    plugins: 'true',
    webpreferences: 'nodeIntegration=yes',
    enableblinkfeatures: 'Evil',
    disableblinkfeatures: 'Useful',
  };
  assert.equal(
    sanitizePreviewWebviewPreferences(webPreferences, params, '/opt/icode/preview-preload.cjs'),
    true,
  );
  assert.equal(webPreferences.preload, '/opt/icode/preview-preload.cjs');
  assert.equal(webPreferences.partition, PREVIEW_PARTITION);
  assert.equal(webPreferences.nodeIntegration, false);
  assert.equal(webPreferences.nodeIntegrationInSubFrames, false);
  assert.equal(webPreferences.nodeIntegrationInWorker, false);
  assert.equal(webPreferences.contextIsolation, true);
  assert.equal(webPreferences.sandbox, true);
  assert.equal(webPreferences.webSecurity, true);
  assert.equal(webPreferences.allowRunningInsecureContent, false);
  assert.equal(webPreferences.webviewTag, false);
  assert.equal(webPreferences.enableBlinkFeatures, '');
  assert.equal(webPreferences.disableBlinkFeatures, '');
  assert.equal(webPreferences.preloadURL, undefined);
  assert.equal(webPreferences.additionalArguments, undefined);
  for (const key of [
    'preload', 'preloadURL', 'allowpopups', 'nodeintegration', 'plugins',
    'webpreferences', 'enableblinkfeatures', 'disableblinkfeatures',
  ]) {
    assert.equal(params[key], undefined, key);
  }
  assert.equal(sanitizePreviewWebviewPreferences(null, params, '/x'), false);
  assert.equal(sanitizePreviewWebviewPreferences(webPreferences, {}, ''), false);
});
