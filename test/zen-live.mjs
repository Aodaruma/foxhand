// Only the fixture's disposable Zen profile is modified.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { launchOrganizationBrowser } from './organization-browser.mjs';

const browserPath = process.env.ZEN || 'C:/Program Files/Zen Browser/zen.exe';
let passed = 0;
function check(name, condition) { assert.ok(condition, name); console.log(`ok ${++passed}: ${name}`); }
async function scenario(companion) {
  const fixture = await launchOrganizationBrowser({ browserPath, companion });
  const client = new Client({ name: 'foxhand-zen-live', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(fixture.url), { requestInit: { headers: { Authorization: `Bearer ${fixture.token}` } } }));
    async function tool(name, args = {}, error = false) {
      const result = await client.callTool({ name, arguments: args });
      const text = result.content?.filter(item => item.type === 'text').map(item => item.text).join('\n');
      if (error) return result.isError || /^ERROR/.test(text);
      assert.ok(!result.isError && !/^ERROR/.test(text), `${name}: ${text}`);
      try { return JSON.parse(text); } catch { return text; }
    }
    const info = await tool('browser_info');
    check('Zen identified while Firefox-compatible browser name is returned', info.browser.isZen && info.browser.source === 'zen-property');
    const tools = (await client.listTools()).tools.map(item => item.name);
    check('standard group query is available as read-only Zen fallback', tools.includes('tab_group_query') && info.features.tabGroups.supported && info.features.tabGroups.readOnly);
    check('all standard group mutations are hidden in Zen', ['tab_group', 'tab_group_update', 'tab_group_move', 'tab_ungroup'].every(name => !tools.includes(name)));
    check('containers remain available in Zen', tools.includes('container_query'));
    check(`Zen tools ${companion ? 'enabled' : 'hidden'} according to companion handshake`, tools.includes('zen_folder_create') === companion);
    check('group query works without depending on the companion', Array.isArray(await tool('tab_group_query')));
    if (!companion) return;
    const settingsURL = await fixture.evaluate('browser.runtime.getURL("popup.html")');

    const before = await tool('zen_workspace_query');
    const active = before.find(space => space.active);
    assert.ok(active, 'initial Zen workspace exists');
    const first = await tool('zen_workspace_create', { name: 'Foxhand test A' });
    const second = await tool('zen_workspace_create', { name: 'Foxhand test B' });
    check('workspace creation leaves active workspace unchanged', (await tool('zen_workspace_query')).find(space => space.active)?.id === active.id);
    check('new workspaces have independent IDs', first.id !== second.id);
    const tab = await tool('tab_create', { url: 'about:blank', active: false, waitForLoad: false });
    await tool('zen_tab_move', { tabIds: [tab.id], workspaceId: first.id });
    const folder = await tool('zen_folder_create', { name: 'Test folder', workspaceId: first.id, tabIds: [tab.id] });
    check('folder contains the fixture tab', folder.tabIds.includes(tab.id));
    const parent = await tool('zen_folder_create', { name: 'Parent', workspaceId: first.id });
    const child = await tool('zen_folder_create', { name: 'Child', parentId: parent.id });
    check('nested folder parent is recorded', child.parentId === parent.id);
    const moved = await tool('zen_folder_move', { folderId: folder.id, parentId: child.id });
    check('existing folder moves into nested hierarchy', moved.parentId === child.id);
    await tool('zen_folder_move', { folderId: parent.id, workspaceId: second.id });
    const folders = await tool('zen_folder_query', { workspaceId: second.id });
    check('folder move preserves entire descendant hierarchy', [folder.id, parent.id, child.id].every(id => folders.some(item => item.id === id && item.workspaceId === second.id)));
    const updated = await tool('zen_folder_update', { folderId: parent.id, name: 'Renamed parent', collapsed: true });
    check('folder rename and collapse are reflected', updated.name === 'Renamed parent' && updated.collapsed);
    check('hierarchy cycles are refused', await tool('zen_folder_move', { folderId: parent.id, parentId: folder.id }, true));
    const rootTabs = await tool('zen_tab_move', { tabIds: [tab.id], workspaceId: second.id });
    check('same-workspace move removes tab from folder', rootTabs[0].workspaceId === second.id && rootTabs[0].folderId === null);
    await tool('zen_tab_move', { tabIds: [tab.id], folderId: child.id });
    check('tab can rejoin a folder', (await tool('zen_folder_query')).find(item => item.id === child.id).tabIds.includes(tab.id));
    // Zen's standard inventory enumerates the active workspace, so activate it before querying.
    await tool('zen_workspace_activate', { workspaceId: second.id });
    const tabs = await tool('tab_query', { query: '*' });
    check('folder membership pins tab and preserves cookie store', tabs.find(item => item.id === tab.id)?.pinned && tabs.find(item => item.id === tab.id)?.cookieStoreId === tab.cookieStoreId);
    const publicGroups = await tool('tab_group_query');
    const childGroup = publicGroups.find(group => group.title === 'Child');
    check('read-only fallback lists existing nested Zen folders', childGroup && publicGroups.some(group => group.title === 'Renamed parent'));
    check('read-only fallback filters member tabs by numeric groupId', (await tool('tab_query', { groupId: childGroup.id })).some(item => item.id === tab.id));
    await tool('zen_workspace_activate', { workspaceId: active.id });
    const renamed = await tool('zen_workspace_update', { workspaceId: second.id, name: 'Renamed workspace' });
    check('workspace rename preserves default container', renamed.name === 'Renamed workspace' && renamed.cookieStoreId === second.cookieStoreId);
    await tool('zen_workspace_activate', { workspaceId: second.id });
    check('workspace switch becomes active', (await tool('zen_workspace_query')).find(space => space.active)?.id === second.id);
    // Workspace changes may replace Zen's browsing contexts; use a fresh settings tab.
    const { context: settingsContext } = await fixture.bidi.send('browsingContext.create', { type: 'tab' });
    await fixture.bidi.send('browsingContext.navigate', { context: settingsContext, url: settingsURL, wait: 'complete' });
    const evaluateSettings = expression => fixture.bidi.evaluate(settingsContext, expression);
    const paused = await evaluateSettings('browser.runtime.sendMessage({type:"set-paused",paused:true})');
    assert.ok(paused.paused, 'fixture paused');
    check('Zen mutation is refused while paused', await tool('zen_folder_update', { folderId: parent.id, name: 'Must not change' }, true));
    await evaluateSettings('browser.runtime.sendMessage({type:"set-paused",paused:false})');
    check('paused rename never changed folder', (await tool('zen_folder_query')).find(item => item.id === parent.id).name === 'Renamed parent');
    await fixture.bidi.send('webExtension.uninstall', { extension: 'foxhand-zen-bridge@aodaruma.github.io' });
    const fallbackInfo = await tool('browser_info');
    check('removing the companion keeps read-only fallback available', fallbackInfo.features.tabGroups.supported && fallbackInfo.features.tabGroups.readOnly && !fallbackInfo.features.zenFolders.supported);
    const fallbackTools = (await client.listTools()).tools.map(item => item.name);
    check('catalog refresh keeps query but removes companion mutations', fallbackTools.includes('tab_group_query') && !fallbackTools.includes('zen_folder_update'));
    check('existing folder and member remain readable without the companion', (await tool('tab_group_query')).some(group => group.id === childGroup.id) && (await tool('tab_query', { groupId: childGroup.id })).some(item => item.id === tab.id));
  } finally { await client.close().catch(() => {}); await fixture.close(); }
}
await scenario(false);
await scenario(true);
console.log(`${passed} Zen live checks passed`);
