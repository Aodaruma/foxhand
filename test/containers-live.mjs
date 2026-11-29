// Real Firefox/Zen + extension + native host + MCP, with disposable profiles only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { launchOrganizationBrowser, until } from './organization-browser.mjs';

const browserPaths = process.argv.length > 2 ? process.argv.slice(2) : [
  'C:/Program Files/Mozilla Firefox/firefox.exe',
  'C:/Program Files/Zen Browser/zen.exe',
];
const fixtureName = 'foxhand_container_live_fixture';
const fixtureUrl = 'https://example.com/';

for (const browserPath of browserPaths) {
  let b, client, report;
  const checks = [];
  const check = (name, condition) => { assert.ok(condition, name); checks.push(name); console.log('ok   ' + name); };
  const message = result => result.content?.find(item => item.type === 'text')?.text || '';
  try {
    b = await launchOrganizationBrowser({ browserPath });
    client = new Client({ name: 'foxhand-containers-live-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(b.url), { requestInit: { headers: { Authorization: 'Bearer ' + b.token } } }));
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    const data = async (name, args = {}) => {
      const result = await call(name, args);
      assert.notEqual(result.isError, true, name + ': ' + message(result));
      return JSON.parse(message(result));
    };
    const identity = await data('browser_info');
    const isZen = /[\\/]Zen Browser[\\/]/i.test(browserPath);
    check('real browser identity matches the executable', identity.browser.isZen === isZen && identity.browser.name === (isZen ? 'Zen' : 'Firefox'));
    check('real browser advertises container methods', ['containers.query', 'containers.create', 'containers.update', 'containers.remove'].every(method => identity.capabilities.includes(method)));
    const listed = (await client.listTools()).tools.map(tool => tool.name);
    check('four container tools exposed by the real MCP server', ['container_query', 'container_create', 'container_update', 'container_remove'].every(name => listed.includes(name)));
    const before = await data('container_query');
    const color = before.supportedColors?.[0] || before.containers[0]?.color || 'blue';
    const icon = before.supportedIcons?.[0] || before.containers[0]?.icon || 'fingerprint';
    const created = await data('container_create', { name: 'Foxhand integration fixture', color, icon });
    check('real container created with a new store', /^firefox-container-[1-9]\d*$/.test(created.cookieStoreId) && !before.containers.some(item => item.cookieStoreId === created.cookieStoreId));
    const matched = await data('container_query', { name: 'Foxhand integration fixture' });
    check('real container query filters by name', matched.containers.length === 1 && matched.containers[0].cookieStoreId === created.cookieStoreId);
    const first = await data('tab_create', { url: 'about:blank', cookieStoreId: created.cookieStoreId, active: false, waitForLoad: false });
    const second = await data('tab_create', { url: 'about:blank', cookieStoreId: created.cookieStoreId, windowId: first.windowId, active: false, waitForLoad: false });
    const standard = await data('tab_create', { url: 'about:blank', cookieStoreId: 'firefox-default', windowId: first.windowId, active: false, waitForLoad: false });
    const ids = [first.id, second.id, standard.id];
    check('real tabs open in the requested cookie stores', first.cookieStoreId === created.cookieStoreId && second.cookieStoreId === created.cookieStoreId && standard.cookieStoreId === 'firefox-default');
    const memberTabs = await data('tab_query', { cookieStoreId: created.cookieStoreId });
    check('real tab query filters by the selected store', memberTabs.length === 2 && memberTabs.every(tab => [first.id, second.id].includes(tab.id) && tab.cookieStoreId === created.cookieStoreId));
    const defaultTabs = await data('tab_query', { cookieStoreId: 'firefox-default' });
    check('default-store query excludes container tabs', defaultTabs.some(tab => tab.id === standard.id) && !defaultTabs.some(tab => [first.id, second.id].includes(tab.id)));

    await data('cookie_set', { tabId: first.id, url: fixtureUrl, name: fixtureName, value: 'container-only', path: '/', secure: true, sameSite: 'lax' });
    await data('cookie_set', { tabId: standard.id, url: fixtureUrl, name: fixtureName, value: 'default-only', path: '/', secure: true, sameSite: 'lax' });
    const cookies = tabId => data('cookie_query', { tabId, url: fixtureUrl, name: fixtureName });
    check('tabs in the same real container share their cookie jar', (await cookies(second.id)).cookies.some(cookie => cookie.value === 'container-only'));
    check('the real default jar stays isolated from the container', (await cookies(standard.id)).cookies.every(cookie => cookie.value === 'default-only') && (await cookies(first.id)).cookies.every(cookie => cookie.value === 'container-only'));

    const updated = await data('container_update', { cookieStoreId: created.cookieStoreId, name: 'Renamed Foxhand fixture' });
    check('real rename preserves the store and its cookies', updated.cookieStoreId === created.cookieStoreId && updated.name === 'Renamed Foxhand fixture' && (await cookies(first.id)).cookies.some(cookie => cookie.value === 'container-only'));
    const duplicateCount = (await data('tab_query')).length;
    const duplicate = await call('tab_create', { duplicateOf: first.id, cookieStoreId: 'firefox-default' });
    check('real duplicate/store mismatch is refused without a new tab', duplicate.isError === true && /INVALID_PARAMS/.test(message(duplicate)) && (await data('tab_query')).length === duplicateCount);
    const privateMismatch = await call('tab_create', { cookieStoreId: 'firefox-private', windowId: first.windowId, active: false });
    check('real normal-window/private-store mismatch is refused', privateMismatch.isError === true && /private/i.test(message(privateMismatch)));
    const unknown = await call('tab_create', { cookieStoreId: 'firefox-container-999999999', windowId: first.windowId });
    check('unknown real container is refused before a tab is created', unknown.isError === true && /INVALID_PARAMS/.test(message(unknown)) && (await data('tab_query')).length === duplicateCount);
    const protectedStore = await call('container_remove', { cookieStoreId: 'firefox-default', confirm: true });
    check('default cookie store cannot be removed', protectedStore.isError === true);
    const refused = await call('container_remove', { cookieStoreId: created.cookieStoreId });
    check('real container deletion requires confirmation and preserves data', refused.isError === true && /confirm:true/.test(message(refused)) && (await cookies(first.id)).cookies.some(cookie => cookie.value === 'container-only'));

    await b.evaluate('browser.runtime.sendMessage({type:"set-paused",paused:true})');
    const pausedRead = await call('container_query');
    const pausedWrite = await call('container_update', { cookieStoreId: created.cookieStoreId, name: 'Must not change' });
    check('real Pause AI blocks container reads and writes', pausedRead.isError === true && /PAUSED/.test(message(pausedRead)) && pausedWrite.isError === true && /PAUSED/.test(message(pausedWrite)));
    await b.evaluate('browser.runtime.sendMessage({type:"set-paused",paused:false})');
    const resumed = await data('container_query', { name: 'Renamed Foxhand fixture' });
    check('real Resume AI restores reads without applying paused writes', resumed.containers.length === 1 && resumed.containers[0].cookieStoreId === created.cookieStoreId);

    await data('tab_close', { tabIds: [first.id, second.id], confirm: true });
    await data('container_remove', { cookieStoreId: created.cookieStoreId, confirm: true });
    check('confirmed real container removal deletes the identity', !(await data('container_query')).containers.some(item => item.cookieStoreId === created.cookieStoreId));
    await until(async () => {
      const remaining = await b.evaluate(`browser.cookies.getAll({url:${JSON.stringify(fixtureUrl)},name:${JSON.stringify(fixtureName)}})`);
      return remaining.every(cookie => cookie.storeId !== created.cookieStoreId);
    }, 5000, 'container cookie removal');
    check('removed real container has no remaining fixture cookies', true);
    check('container removal preserves the default jar', (await cookies(standard.id)).cookies.some(cookie => cookie.value === 'default-only'));
    await data('cookie_remove', { tabId: standard.id, url: fixtureUrl, name: fixtureName, confirm: true });
    await data('tab_close', { tabIds: [standard.id], confirm: true });
    check('fixture tabs cleaned up without closing other tabs', !(await data('tab_query')).some(tab => ids.includes(tab.id)));
    report = { ok: true, browser: identity.browser, checks, fixtureTabCount: ids.length };
  } catch (error) {
    report = { ok: false, browserPath, checks, error: error.message };
    process.exitCode = 1;
    console.error(error.stack || error);
  } finally {
    try { await client?.close(); }
    finally {
      if (b) {
        fs.writeFileSync(path.join(b.task, 'containers-results.json'), JSON.stringify(report, null, 2));
        await b.close();
        console.log('Results: ' + path.join(b.task, 'containers-results.json'));
      }
    }
  }
}
