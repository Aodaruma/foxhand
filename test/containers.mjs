// Real extension + MCP tool handlers/SDK, with browser APIs isolated in a VM.
// No user profile, native registration or HTTP listener is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ExtensionBridge } from '../mcp-server/dist/bridge/bridge.js';
import { registerContainerTools } from '../mcp-server/dist/tools/containers.js';
import { registerTabTools } from '../mcp-server/dist/tools/tabs.js';
import { getMessage } from './i18n-mock.mjs';

const source = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
const manifest = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
const event = () => { const listeners = []; return { addListener: (f) => listeners.push(f), fire: (...args) => listeners.map((f) => f(...args)) }; };
const config = { port: 18999, bind: '127.0.0.1', token: 'test-only-token', confirmDestructive: true, cmdTimeoutMs: 1000, allowWsl: false };
const fixture = async (mode = 'supported') => {
  const bridge = new ExtensionBridge({ cmdTimeoutMs: 1000 });
  const changes = [], timers = new Set(), identities = [{ cookieStoreId: 'firefox-container-2', name: 'Work', color: 'blue', icon: 'briefcase' }];
  const tabs = [{ id: 7, windowId: 1, index: 0, url: 'https://example.com', title: 'Work', status: 'complete', cookieStoreId: 'firefox-container-2' }, { id: 8, windowId: 1, index: 1, url: 'https://example.org', title: 'Default', cookieStoreId: 'firefox-default' }];
  const messages = event(), runtimeMessages = event(), store = { mcpToken: config.token, mcpShowCursor: false };
  let hello, queryHook;
  const api = {
    query: async (q) => { if (mode === 'disabled') throw new Error('Containers disabled'); if (queryHook) await queryHook(); return identities.filter((v) => !q.name || v.name === q.name); },
    getSupportedColors: async () => [{ color: 'blue', colorCode: '#0000ff' }, { color: 'red', colorCode: '#ff0000' }],
    getSupportedIcons: async () => [{ icon: 'briefcase', iconUrl: 'resource://test/briefcase.svg' }, { icon: 'fingerprint', iconUrl: 'resource://test/fingerprint.svg' }],
    create: async (details) => { changes.push(['create', details]); const identity = { cookieStoreId: 'firefox-container-3', ...details }; identities.push(identity); return identity; },
    update: async (id, details) => { changes.push(['update', id, details]); return Object.assign(identities.find((v) => v.cookieStoreId === id), details); },
    remove: async (id) => { changes.push(['remove', id]); identities.splice(identities.findIndex((v) => v.cookieStoreId === id), 1); },
  };
  const port = { onMessage: messages, onDisconnect: event(), disconnect() {}, postMessage(message) {
    if (message.hello) {
      hello = message.hello;
      bridge.connect({ send: (msg) => messages.fire(msg) }, hello);
      messages.fire({ hostStatus: { version: manifest.version, protocol: 2, listening: true } });
    } else if (message.hostConfig) bridge.setPaused(message.hostConfig.paused === true);
    else bridge.receive(message);
  } };
  const browser = {
    i18n: { getMessage }, runtime: { id: 'test@example', getManifest: () => manifest, connectNative: () => port, getURL: (p = '') => 'moz-extension://fixture/' + p, getBrowserInfo: async () => ({ name: 'Firefox', version: '160.0' }), getPlatformInfo: async () => ({ os: 'win', arch: 'x86-64' }), onMessage: runtimeMessages },
    contextualIdentities: mode === 'absent' ? undefined : api,
    storage: { local: { get: async (keys) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])), set: async (value) => Object.assign(store, value) } },
    tabs: { query: async () => tabs, get: async (id) => tabs.find((v) => v.id === id), create: async (details) => { changes.push(['tab', details]); return { id: 9, index: 2, windowId: details.windowId || 1, ...details }; }, duplicate: async (id) => { changes.push(['duplicate', id]); return tabs[0]; }, onUpdated: event(), onRemoved: event(), onActivated: event() },
    windows: { get: async (id) => ({ id, incognito: id === 2 }), getLastFocused: async () => ({ id: 1, incognito: false }) },
    downloads: { onChanged: event() }, browserAction: { setBadgeText() {}, setBadgeBackgroundColor() {}, setTitle() {} },
  };
  const later = (fn, ms) => { const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms); timers.add(timer); return timer; };
  const ctx = vm.createContext({ browser, console: { log() {} }, setTimeout: later, clearTimeout: (timer) => { clearTimeout(timer); timers.delete(timer); }, crypto: globalThis.crypto, Promise, Uint8Array, URL, AbortController, AbortSignal });
  vm.runInContext(source, ctx);
  for (let tries = 0; !hello && tries < 100; tries++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(hello, 'extension sent hello');
  const server = new McpServer({ name: 'containers-test', version: '0' });
  registerContainerTools(server, bridge, config);
  registerTabTools(server, bridge, config);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'containers-test', version: '0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const settings = { id: browser.runtime.id, url: browser.runtime.getURL('options.html') };
  return { hello, api, identities, changes, bridge, client,
    tool: (name, args = {}) => client.callTool({ name, arguments: args }),
    ask: async (message) => { const replies = runtimeMessages.fire(message, settings); return (await Promise.all(replies)).find((r) => r !== undefined); },
    hook: (fn) => { queryHook = fn; },
    async close() { for (const timer of timers) clearTimeout(timer); bridge.disconnect(); await client.close(); await server.close(); },
  };
};
const output = (result) => result.content.filter((v) => v.type === 'text').map((v) => v.text).join('\n');
const json = (result) => { assert.ok(!result.isError, output(result)); return JSON.parse(output(result)); };
const fails = (result, pattern) => { assert.equal(result.isError, true, output(result)); assert.match(output(result), pattern); };
const test = async (name, fn) => { await fn(); console.log('ok  ' + name); };

assert.ok(manifest.permissions.includes('contextualIdentities'));
const f = await fixture();
try {
  await test('advertises supported container methods', async () => assert.ok(f.hello.capabilities.includes('containers.remove')));
  await test('query returns identities and current supported color/icon identifiers', async () => {
    const result = json(await f.tool('container_query', { name: 'Work' }));
    assert.equal(result.containers[0].cookieStoreId, 'firefox-container-2');
    assert.deepEqual(result.supportedColors, ['blue', 'red']);
  });
  await test('query filters tabs by cookie store and returns it', async () => {
    const result = json(await f.tool('tab_query', { cookieStoreId: 'firefox-container-2' }));
    assert.deepEqual(result.map((t) => t.id), [7]); assert.equal(result[0].cookieStoreId, 'firefox-container-2');
    assert.equal(json(await f.tool('tab_query', { cookieStoreId: 'firefox-private' })).length, 0);
  });
  await test('creates and updates a container without copying cookie data', async () => {
    const created = json(await f.tool('container_create', { name: '  Test  ', icon: 'fingerprint', color: 'red' }));
    assert.equal(created.name, 'Test'); assert.equal(created.cookieStoreId, 'firefox-container-3');
    assert.equal(json(await f.tool('container_update', { cookieStoreId: created.cookieStoreId, name: 'Renamed' })).name, 'Renamed');
    assert.ok(!('cookies' in f.api));
  });
  await test('validates fields before mutation, including unsupported current colors', async () => {
    const count = f.changes.length;
    fails(await f.tool('container_create', { name: '', icon: 'fingerprint', color: 'red' }), /name|small/i);
    fails(await f.tool('container_create', { name: 'Nope', icon: 'fingerprint', color: 'obsolete-color' }), /INVALID_PARAMS/);
    fails(await f.tool('container_update', { cookieStoreId: 'firefox-container-2' }), /INVALID_PARAMS/);
    await assert.rejects(f.bridge.call('containers.create', { name: 2, color: 'red', icon: 'fingerprint' }), (e) => e.code === 'INVALID_PARAMS');
    assert.equal(f.changes.length, count);
  });
  await test('opens in the selected store and refuses duplicate/store mismatch', async () => {
    assert.equal(json(await f.tool('tab_create', { url: 'example.com', cookieStoreId: 'firefox-container-2', waitForLoad: false })).cookieStoreId, 'firefox-container-2');
    const count = f.changes.length;
    fails(await f.tool('tab_create', { duplicateOf: 7, cookieStoreId: 'firefox-default' }), /INVALID_PARAMS/);
    await assert.rejects(f.bridge.call('tab.create', { duplicateOf: 7, cookieStoreId: 'firefox-default' }), (e) => e.code === 'INVALID_PARAMS');
    fails(await f.tool('tab_create', { cookieStoreId: 'firefox-container-999' }), /INVALID_PARAMS/);
    fails(await f.tool('tab_create', { cookieStoreId: 'firefox-container-2', windowId: 2 }), /private/);
    fails(await f.tool('tab_create', { cookieStoreId: 'firefox-private', windowId: 1 }), /private/);
    assert.equal(f.changes.length, count);
    assert.equal(json(await f.tool('tab_create', { cookieStoreId: 'firefox-private', windowId: 2 })).cookieStoreId, 'firefox-private');
    assert.equal(json(await f.tool('tab_create', { cookieStoreId: 'firefox-default', windowId: 1 })).cookieStoreId, 'firefox-default');
  });
  await test('default/private stores cannot be renamed or removed, even over the native bridge', async () => {
    const count = f.changes.length;
    fails(await f.tool('container_update', { cookieStoreId: 'firefox-default', name: 'Nope' }), /cookieStoreId|Invalid/i);
    for (const id of ['firefox-default', 'firefox-private', 'firefox-container-0', 'firefox-container-2junk']) {
      await assert.rejects(f.bridge.call('containers.remove', { cookieStoreId: id, confirm: true }), (e) => e.code === 'INVALID_PARAMS');
    }
    assert.equal(f.changes.length, count);
  });
  await test('both MCP and native bridge require deletion confirmation', async () => {
    const count = f.changes.length;
    fails(await f.tool('container_remove', { cookieStoreId: 'firefox-container-3' }), /confirm:true/);
    await assert.rejects(f.bridge.call('containers.remove', { cookieStoreId: 'firefox-container-3' }), (e) => e.code === 'INVALID_PARAMS');
    assert.equal(f.changes.length, count);
    assert.equal(json(await f.tool('container_remove', { cookieStoreId: 'firefox-container-3', confirm: true })).removed, 'firefox-container-3');
  });
  await test('pause stops reads/mutations and resumes normally', async () => {
    await f.ask({ type: 'set-paused', paused: true });
    const count = f.changes.length;
    fails(await f.tool('container_query'), /PAUSED/);
    fails(await f.tool('container_create', { name: 'Nope', icon: 'fingerprint', color: 'red' }), /PAUSED/);
    assert.equal(f.changes.length, count);
    await f.ask({ type: 'set-paused', paused: false });
    assert.equal(json(await f.tool('container_query')).containers.length, 1);
  });
  await test('pause during asynchronous validation prevents a pending mutation', async () => {
    let started, release;
    const began = new Promise((r) => { started = r; });
    const gate = new Promise((r) => { release = r; });
    f.hook(async () => { started(); await gate; });
    const count = f.changes.length;
    const pending = f.tool('container_update', { cookieStoreId: 'firefox-container-2', name: 'Nope' });
    await began;
    await f.ask({ type: 'set-paused', paused: true });
    release();
    fails(await pending, /PAUSED|CANCELLED/);
    assert.equal(f.changes.length, count);
    f.hook(null);
    await f.ask({ type: 'set-paused', paused: false });
  });
  await test('older browsers without supported identifier methods still support containers', async () => {
    delete f.api.getSupportedColors; delete f.api.getSupportedIcons;
    const result = json(await f.tool('container_query'));
    assert.equal(result.supportedColors, undefined);
    assert.equal(json(await f.tool('container_update', { cookieStoreId: 'firefox-container-2', name: 'Legacy' })).name, 'Legacy');
  });
} finally { await f.close(); }

for (const mode of ['absent', 'disabled']) {
  const unsupported = await fixture(mode);
  try {
    await test(`${mode} containers are not advertised and fail without side effects`, async () => {
      assert.ok(!unsupported.hello.capabilities.some((v) => v.startsWith('containers.')));
      fails(await unsupported.tool('container_query'), /NOT_SUPPORTED/);
      fails(await unsupported.tool('tab_create', { cookieStoreId: 'firefox-container-2' }), /NOT_SUPPORTED/);
      assert.equal(unsupported.changes.length, 0);
    });
  } finally { await unsupported.close(); }
}
