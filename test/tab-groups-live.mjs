// Real Firefox + extension + native host + MCP SDK, using a disposable profile only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { launchOrganizationBrowser } from './organization-browser.mjs';

const checks = [];
function check(name, condition) { assert.ok(condition, name); checks.push(name); console.log('ok   ' + name); }
const browserPath = process.argv[2] || 'C:/Program Files/Mozilla Firefox/firefox.exe';
let b, client, report;
try {
  b = await launchOrganizationBrowser({ browserPath });
  client = new Client({ name: 'foxhand-tab-groups-live-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(b.url), { requestInit: { headers: { Authorization: 'Bearer ' + b.token } } }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const message = result => result.content?.find(item => item.type === 'text')?.text || '';
  const data = async (name, args = {}) => {
    const result = await call(name, args);
    assert.notEqual(result.isError, true, name + ': ' + message(result));
    return JSON.parse(message(result));
  };
  const identity = await data('browser_info');
  check('real Firefox identity detected', identity.browser.isZen === false && identity.browser.name === 'Firefox');
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  check('five group tools exposed on Firefox', ['tab_group_query', 'tab_group', 'tab_group_update', 'tab_group_move', 'tab_ungroup'].every(name => tools.includes(name)));
  check('Zen tools absent on Firefox', tools.every(name => !name.startsWith('zen_')));
  const firstWindow = await data('window_create', { url: 'about:blank' });
  const tabs = [];
  for (let index = 0; index < 3; index++) tabs.push(await data('tab_create', { url: 'about:blank', windowId: firstWindow.id, active: false, waitForLoad: false }));
  const ids = tabs.map(tab => tab.id);
  await data('tab_pin', { tabId: ids[2], pinned: true });
  const refusedPinned = await call('tab_group', { tabIds: ids });
  check('real pinned tabs rejected without opt-in', refusedPinned.isError === true && /Pinned tabs/.test(message(refusedPinned)));
  check('refusal preserves pinning', (await data('tab_query', { windowId: firstWindow.id })).find(tab => tab.id === ids[2]).pinned === true);
  const group = await data('tab_group', { tabIds: ids.slice(0, 2) });
  check('real group created', Number.isInteger(group.groupId) && group.groupId >= 0 && group.windowId === firstWindow.id);
  const members = await data('tab_query', { groupId: group.groupId });
  check('real tab membership and metadata match', members.length === 2 && ids.slice(0, 2).every(id => members.some(tab => tab.id === id && tab.groupId === group.groupId)));
  const updated = await data('tab_group_update', { groupId: group.groupId, title: 'Foxhand integration fixture', color: 'purple', collapsed: true });
  check('real group title color and collapse updated', updated.title === 'Foxhand integration fixture' && updated.color === 'purple' && updated.collapsed === true);
  await data('tab_group', { tabIds: [ids[2]], groupId: group.groupId, allowUnpin: true, confirm: true });
  const afterUnpin = await data('tab_query', { groupId: group.groupId });
  check('confirmed unpin adds the pinned fixture only', afterUnpin.length === 3 && afterUnpin.every(tab => ids.includes(tab.id) && tab.pinned === false));
  const noConfirm = await call('tab_ungroup', { tabIds: [ids[0]] });
  check('real ungroup requires confirmation', noConfirm.isError === true && /confirm:true/.test(message(noConfirm)));
  await data('tab_ungroup', { tabIds: [ids[0]], confirm: true });
  check('ungroup keeps the real tab open', (await data('tab_query', { windowId: firstWindow.id })).find(tab => tab.id === ids[0]).groupId === -1);
  await data('tab_group', { tabIds: [ids[0]], groupId: group.groupId });
  const secondWindow = await data('window_create', { url: 'about:blank' });
  const moved = await data('tab_group_move', { groupId: group.groupId, windowId: secondWindow.id, index: -1 });
  check('real group moves to an explicit normal window', moved.windowId === secondWindow.id);
  const movedMembers = await data('tab_query', { groupId: group.groupId });
  check('all fixture tabs move with the real group', movedMembers.length === 3 && movedMembers.every(tab => tab.windowId === secondWindow.id && ids.includes(tab.id)));
  await b.evaluate('browser.runtime.sendMessage({type:"set-paused",paused:true})');
  const paused = await call('tab_group_query');
  check('real Pause AI blocks group reads', paused.isError === true && /PAUSED/.test(message(paused)));
  await b.evaluate('browser.runtime.sendMessage({type:"set-paused",paused:false})');
  check('real Resume AI restores group reads', (await data('tab_group_query', { groupId: group.groupId })).length === 1);
  await data('tab_ungroup', { tabIds: ids, confirm: true });
  check('real empty group disappears', (await data('tab_group_query', { groupId: group.groupId })).length === 0);
  const remaining = await data('tab_query', { windowId: secondWindow.id });
  check('all fixture tabs remain open after final ungroup', ids.every(id => remaining.some(tab => tab.id === id && tab.groupId === -1)));
  await data('tab_close', { tabIds: ids, confirm: true });
  report = { ok: true, browser: identity.browser, checks, fixtureTabCount: ids.length };
} catch (error) {
  report = { ok: false, checks, error: error.message };
  process.exitCode = 1;
  console.error(error.stack || error);
} finally {
  try { await client?.close(); }
  finally {
    if (b) {
      fs.writeFileSync(path.join(b.task, 'tab-groups-results.json'), JSON.stringify(report, null, 2));
      await b.close();
      console.log('Results: ' + path.join(b.task, 'tab-groups-results.json'));
    }
  }
}
