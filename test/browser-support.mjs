import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { isHello } from '../shared/dist/protocol.js';

const source = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
const identity = source.slice(source.indexOf('async function browserIdentity()'), source.indexOf('\nfunction toBridgeError'));
async function identify(info, fail = false) {
  return vm.runInNewContext(`${identity}\nbrowserIdentity()`, {
    B: { runtime: {} },
    call: async () => { if (fail) throw new Error('unavailable'); return info; },
  });
}
const firefox = await identify({ name: 'Firefox', vendor: 'Mozilla', version: '160.0.1' });
assert.equal(firefox.isZen, false);
assert.equal(firefox.version, '160.0.1');
const zen = await identify({ name: 'Firefox', vendor: 'Mozilla', version: '160.0.1', zen: { version: '1.24.3b' } });
assert.equal(zen.isZen, true);
assert.equal(zen.name, 'Zen');
assert.equal(zen.version, '1.24.3b');
assert.equal(zen.engineVersion, '160.0.1');
assert.equal(zen.source, 'zen-property');
assert.equal((await identify({ name: 'Zen Browser', version: '1.0' })).isZen, true);
assert.equal((await identify({ name: 'Zenith', version: '1.0' })).isZen, false);
assert.equal((await identify({ name: 'Firefox', zen: {} })).isZen, false);
assert.equal((await identify(null)).isZen, false);
assert.equal((await identify({}, true)).source, 'unknown');
const hello = { extensionId: 'test', version: '0.5.9', capabilities: [] };
assert.equal(isHello({ hello }), true);
assert.equal(isHello({ hello: { ...hello, browser: zen } }), true);
assert.equal(isHello({ hello: { ...hello, browser: { ...zen, isZen: 'yes' } } }), false);
assert.equal(isHello({ hello: { ...hello, browser: { ...zen, source: 'guessed' } } }), false);
console.log('Browser detection and compatible hello validation passed');

// Exercise the real background so a late catalog refresh cannot undo Pause AI.
const manifest = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
const event = () => {
  const listeners = [];
  return { addListener: listener => listeners.push(listener), fire: (...args) => listeners.map(listener => listener(...args)) };
};
const nativeMessages = [];
const runtimeMessages = event();
const nativePort = { onMessage: event(), onDisconnect: event(), postMessage: message => nativeMessages.push(message) };
const stored = { mcpToken: 'browser-support-test-token-only', mcpShowCursor: false };
const info = { name: 'Firefox', vendor: 'Mozilla', version: '160.0.1' };
let infoGate, infoEntered = false, pauseWriteGate, pauseWriteEntered = false, idReadHook;
const browser = {
  runtime: {
    get id() { if (idReadHook) idReadHook(); return manifest.browser_specific_settings.gecko.id; },
    getManifest: () => manifest,
    getBrowserInfo: () => {
      if (!infoGate) return Promise.resolve(info);
      const pending = infoGate;
      infoGate = null;
      infoEntered = true;
      return pending.promise;
    },
    getPlatformInfo: async () => ({ os: 'win', arch: 'x86-64' }),
    getURL: (part = '') => 'moz-extension://browser-support-test/' + part,
    onMessage: runtimeMessages,
    connectNative: () => nativePort,
  },
  storage: { local: {
    get: async keys => Object.fromEntries(keys.filter(key => key in stored).map(key => [key, stored[key]])),
    set: values => {
      Object.assign(stored, values);
      if (values.mcpPaused === true && pauseWriteGate) { pauseWriteEntered = true; return pauseWriteGate.promise; }
      return Promise.resolve();
    },
  } },
  tabs: { query: async () => [], onUpdated: event(), onRemoved: event(), onActivated: event() },
};
const context = vm.createContext({ browser, crypto: globalThis.crypto, URL, Uint8Array, AbortController, AbortSignal,
  setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout,
  setInterval: (...args) => setInterval(...args).unref(), console: { log() {} } });
const deferred = () => vm.runInContext('(() => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; })()', context);
const until = async predicate => {
  for (let count = 0; count < 200 && !predicate(); count++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), 'Background VM did not reach the expected state');
};
const response = id => nativeMessages.find(message => message.id === id);
const hellos = () => nativeMessages.filter(message => message.hello);
const settings = { id: manifest.browser_specific_settings.gecko.id, url: 'moz-extension://browser-support-test/options.html' };
const pause = value => Promise.all(runtimeMessages.fire({ type: 'set-paused', paused: value }, settings));
const beginProbe = id => {
  const pending = deferred();
  infoGate = pending;
  infoEntered = false;
  nativePort.onMessage.fire({ id, method: 'browser.info', params: {} });
  return pending;
};
vm.runInContext(source, context);
await until(() => hellos().length === 1);
nativePort.onMessage.fire({ hostStatus: { version: manifest.version, protocol: 2, listening: true } });

let helloCount = hellos().length;
const pausedProbe = beginProbe('paused-probe');
await until(() => infoEntered);
await pause(true);
pausedProbe.resolve(info);
await until(() => response('paused-probe'));
assert.equal(response('paused-probe').ok, false);
assert.match(response('paused-probe').error.code, /^(PAUSED|CANCELLED)$/);
assert.equal(hellos().length, helloCount, 'A paused catalog probe must not publish hello');
await pause(false);

const cancelledProbe = beginProbe('cancelled-probe');
await until(() => infoEntered);
nativePort.onMessage.fire({ cancel: 'cancelled-probe' });
cancelledProbe.resolve(info);
await until(() => response('cancelled-probe'));
assert.equal(response('cancelled-probe').error.code, 'CANCELLED');
assert.equal(hellos().length, helloCount, 'A cancelled catalog probe must not publish hello');

const racingProbe = beginProbe('racing-probe');
await until(() => infoEntered);
pauseWriteGate = deferred();
pauseWriteEntered = false;
const pausePending = pause(true);
await until(() => pauseWriteEntered);
// Complete the persisted Pause write while buildHello is constructing its snapshot.
idReadHook = () => { idReadHook = null; pauseWriteGate.resolve(); };
racingProbe.resolve(info);
await pausePending;
await until(() => response('racing-probe'));
assert.equal(response('racing-probe').ok, false);
assert.match(response('racing-probe').error.code, /^(PAUSED|CANCELLED)$/);
assert.equal(hellos().length, helloCount, 'A stale hello must not follow the Pause hostConfig');
pauseWriteGate = null;
await pause(false);

nativePort.onMessage.fire({ id: 'normal-probe', method: 'browser.info', params: {} });
await until(() => response('normal-probe'));
assert.equal(response('normal-probe').ok, true);
assert.equal(hellos().length, helloCount + 1, 'A normal catalog probe must refresh hello');
assert.equal(hellos().at(-1).hello.paused, false);
console.log('Catalog refresh respects Pause AI, cancellation and a late Pause snapshot race');
