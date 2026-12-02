'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../appsscript.json');
const editorManifest = require('../manifests/editor-addon.appsscript.json');
const core = require('../src/core.js');
const { makeEnv } = require('./harness.js');

const G = (s) => 'https://www.googleapis.com/auth/' + s;

test('scopes are exactly the minimal list documented in the README', () => {
  assert.deepEqual([...manifest.oauthScopes].sort(), [
    G('calendar.addons.execute'),
    G('documents.currentonly'),
    G('drive.addons.metadata.readonly'),
    G('drive.file'),
    G('gmail.addons.current.message.readonly'),
    G('gmail.addons.execute'),
    G('script.external_request'),
    G('script.locale'),
    G('spreadsheets.currentonly'),
  ]);
  for (const broad of ['gmail.readonly', 'gmail.modify', 'drive', 'drive.readonly', 'calendar', 'calendar.readonly', 'documents', 'spreadsheets']) {
    assert.ok(!manifest.oauthScopes.includes(G(broad)), broad);
  }
});

test('UrlFetch is locked to crossly.net', () => {
  assert.deepEqual(manifest.urlFetchWhitelist, ['https://crossly.net/']);
  assert.equal(manifest.runtimeVersion, 'V8');
});

test('every trigger and universal action names a real global function', () => {
  const env = makeEnv();
  const a = manifest.addOns;
  const fns = [
    a.common.homepageTrigger.runFunction,
    ...a.common.universalActions.filter((u) => u.runFunction).map((u) => u.runFunction),
    ...a.gmail.contextualTriggers.map((t) => t.onTriggerFunction),
    a.drive.homepageTrigger.runFunction,
    a.drive.onItemsSelectedTrigger.runFunction,
    a.calendar.homepageTrigger.runFunction,
    a.docs.homepageTrigger.runFunction,
    a.sheets.homepageTrigger.runFunction,
  ];
  for (const fn of fns) assert.equal(typeof env.context[fn], 'function', fn);
  assert.equal(typeof env.context.crosslyAuthCallback, 'function', 'OAuth callback');
});

test('openLinkUrlPrefixes cover every path the cards may open', () => {
  const prefixes = manifest.addOns.common.openLinkUrlPrefixes;
  for (const p of core.LINK_PATHS) assert.ok(prefixes.includes(core.WEB_BASE + p), p);
  for (const u of manifest.addOns.common.universalActions.filter((x) => x.openLink)) {
    assert.ok(prefixes.some((p) => u.openLink.startsWith(p)), u.openLink);
  }
});

test('OAuth2 library and the Advanced Drive service are declared', () => {
  const lib = manifest.dependencies.libraries.find((l) => l.userSymbol === 'OAuth2');
  assert.equal(lib.libraryId, '1B7FSrk5Zi6L1rSxxTDgDEUsPzlukDsi4KGuTMorsTQHhGBzBkMun4iDF');
  assert.deepEqual(manifest.dependencies.enabledAdvancedServices, [{ userSymbol: 'Drive', serviceId: 'drive', version: 'v3' }]);
});

test('the editor add-on manifest variant keeps the original three scopes and no addOns section', () => {
  assert.deepEqual([...editorManifest.oauthScopes].sort(), [G('script.container.ui'), G('script.external_request'), G('spreadsheets.currentonly')]);
  assert.equal(editorManifest.addOns, undefined);
});
