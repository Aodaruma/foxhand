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
