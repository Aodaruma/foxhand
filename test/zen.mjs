// Exercises the actual privileged adapter, ordinary extension transport and MCP schemas.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { z } from 'zod';
import { registerZenTools } from '../mcp-server/dist/tools/zen.js';

const source = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const context = vm.createContext({});
vm.runInContext(source('../zen-bridge/experiments/zen/core.js'), context);
const writes = [];
let nextId = 20;
class Element {
  constructor(kind, attributes = {}) {
    this.kind = kind; this.attributes = { ...attributes }; this.children = []; this.parentElement = null;
    this.classList = { contains: name => name === this.kind };
  }
  get group() { return this.parentElement?.parentElement?.isZenFolder ? this.parentElement.parentElement : null; }
  get lastElementChild() { return this.children.at(-1); }
  get ownerGlobal() { return window; }
  hasAttribute(key) { return key in this.attributes; }
  getAttribute(key) { return this.attributes[key] || ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  insertBefore(item, before) {
    if (item.parentElement) item.parentElement.children.splice(item.parentElement.children.indexOf(item), 1);
    item.parentElement = this;
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, item);
  }
  append(item) { this.insertBefore(item, null); }
  after(item) { this.parentElement.insertBefore(item, this.parentElement.children[this.parentElement.children.indexOf(this) + 1] || null); }
  contains(item) { return this === item || this.children.some(child => child.contains(item)); }
  querySelectorAll(kind) { return this.children.flatMap(child => [...(child.kind === kind ? [child] : []), ...child.querySelectorAll(kind)]); }
  dispatchEvent(event) { writes.push(['event', this.id, event.type]); }
}
class Folder extends Element {
  constructor(id, space, name = id) {
    super('zen-folder', { 'zen-workspace-id': space }); this.id = id; this.label = name; this.isZenFolder = true; this.collapsed = false;
    this.groupContainer = new Element('group-container'); this.groupContainer.parentElement = this; this.children = [this.groupContainer];
    const placeholder = makeTab({ 'zen-empty-tab': 'true', 'zen-workspace-id': space }); this.groupContainer.append(placeholder);
  }
  get tabs() { return this.groupContainer.children.flatMap(child => child.isZenFolder ? child.tabs : child.kind === 'tab' ? [child] : []); }
  addTabs(selected) {
    for (const tab of selected) { tab.pinned = true; this.groupContainer.append(tab); }
    writes.push(['addTabs', this.id, selected.map(tab => tab.id)]);
  }
}
const nativeTabs = new Map();
function makeTab(attrs = {}) {
  const tab = new Element('tab', attrs); tab.id = ++nextId; tab.pinned = false; tab.linkedBrowser = {}; tab.cookieStoreId = 'firefox-container-2';
  nativeTabs.set(tab.id, tab); return tab;
}
const root = new Element('tabs');
const spaces = [
  { uuid: 'a', name: 'Work', containerTabId: 2, theme: { color: 'blue' } },
  { uuid: 'b', name: 'Personal', containerTabId: 0, theme: { color: 'green' } },
];
const areas = new Map();
function addArea(key) {
  const pinnedTabsContainer = new Element('pins'); const tabsContainer = new Element('normal');
  pinnedTabsContainer.append(new Element('pinned-tabs-container-separator'));
  root.append(pinnedTabsContainer); root.append(tabsContainer);
  const area = { pinnedTabsContainer, tabsContainer }; areas.set(key, area); return area;
}
addArea('a'); addArea('b');
const window = {
  CustomEvent: class { constructor(type) { this.type = type; } },
  gBrowser: {
    tabContainer: root,
    zenHandleTabMove(folder, callback) { writes.push(['move-wrapper', folder.id]); callback(); },
    TabStateFlusher: { flush() { writes.push(['flush']); } },
  },
  gZenWorkspaces: {
    activeWorkspace: 'a', privateWindowOrDisabled: false,
    getWorkspaces: () => [...spaces], workspaceElement: key => areas.get(key),
    async createAndSaveWorkspace(name, icon, dontChange) {
      writes.push(['create-workspace', dontChange]); const created = { uuid: 'c', name, containerTabId: 0 }; spaces.push(created); addArea('c'); return created;
    },
    saveWorkspace(space) { writes.push(['save-workspace']); spaces[spaces.findIndex(item => item.uuid === space.uuid)] = space; },
    async changeWorkspaceWithID(key) { writes.push(['activate', key]); this.activeWorkspace = key; },
    moveTabsToWorkspace(selected, key) {
      writes.push(['move-tabs', selected.map(tab => tab.id), key]);
      for (const tab of selected) {
        const container = areas.get(key)[tab.pinned ? 'pinnedTabsContainer' : 'tabsContainer'];
        if (container.contains(tab)) continue;
        tab.setAttribute('zen-workspace-id', key); container.append(tab);
      }
    },
  },
  gZenFolders: {
    createFolder(selected, options) {
      writes.push(['create-folder']); const folder = new Folder('folder-' + ++nextId, options.workspaceId, options.label); folder.collapsed = options.collapsed;
      if (options.insertAfter) options.insertAfter.after(folder);
      else areas.get(options.workspaceId).pinnedTabsContainer.insertBefore(folder, areas.get(options.workspaceId).pinnedTabsContainer.lastElementChild);
      folder.addTabs(selected); return folder;
    },
  },
};
const env = {
  appName: 'zen', zenVersion: '1.24.3b',
  getWindow: key => { assert.ok(key === undefined || key === 1); return window; },
  getWindowId: target => target === window ? 1 : 2, getTabId: tab => tab.id,
  getTab: key => { if (!nativeTabs.has(key)) throw new Error('No tab'); return nativeTabs.get(key); },
  maxFolderDepth: () => 5,
};
const core = context.FoxhandZenCore(env);
const invoke = (method, params = {}) => core.invoke(method, params).then(plain);
const refused = async (method, params, code = 'INVALID_PARAMS') => {
  const count = writes.length;
  await assert.rejects(invoke(method, params), error => error.code === code);
  assert.equal(writes.length, count, 'invalid requests must not mutate browser state');
};
assert.equal((await invoke('zen.status')).available, true);
assert.equal((await context.FoxhandZenCore({ ...env, appName: 'firefox' }).invoke('zen.status', {})).available, false);
window.gZenWorkspaces.privateWindowOrDisabled = true;
await refused('zen.folders.query', {}, 'NOT_SUPPORTED');
window.gZenWorkspaces.privateWindowOrDisabled = false;
await refused('eval', { code: 'anything' }, 'UNKNOWN_METHOD');
await refused('zen.folders.create', { name: '   ' });
await refused('zen.folders.create', { name: 'Test', workspaceId: 'missing' });
const tab = makeTab({ 'zen-workspace-id': 'a' }); areas.get('a').tabsContainer.append(tab);
const folder = await invoke('zen.folders.create', { name: 'Project', tabIds: [tab.id] });
assert.equal(folder.name, 'Project'); assert.equal(folder.parentId, null); assert.deepEqual(folder.tabIds, [tab.id]);
assert.equal(tab.pinned, true);
const child = await invoke('zen.folders.create', { name: 'Child', parentId: folder.id, collapsed: true });
assert.equal(child.parentId, folder.id); assert.equal(child.collapsed, true); assert.deepEqual(child.tabIds, []);
assert.equal((await invoke('zen.folders.query')).length, 2);
assert.equal((await invoke('zen.folders.update', { folderId: folder.id, name: 'Renamed', collapsed: true })).name, 'Renamed');
await refused('zen.folders.update', { folderId: folder.id });
await refused('zen.folders.move', { folderId: folder.id, parentId: child.id });
await refused('zen.folders.move', { folderId: child.id, parentId: child.id });
await refused('zen.folders.move', { folderId: child.id, parentId: folder.id, workspaceId: 'b' });
const originalNative = nativeTabs.get(tab.id);
await invoke('zen.folders.move', { folderId: folder.id, workspaceId: 'b' });
const tree = await invoke('zen.folders.query', { workspaceId: 'b' });
assert.equal(tree.length, 2); assert.equal(tree.find(item => item.id === child.id).parentId, folder.id);
assert.equal(originalNative.getAttribute('zen-workspace-id'), 'b'); assert.equal(originalNative.cookieStoreId, 'firefox-container-2');
assert.ok(writes.some(item => item[0] === 'move-wrapper' && item[1] === folder.id));
await refused('zen.folders.create', { name: 'Wrong workspace', workspaceId: 'a', tabIds: [tab.id] });
const tab2 = makeTab({ 'zen-workspace-id': 'a' }); areas.get('a').tabsContainer.append(tab2);
Object.defineProperty(tab2, 'ownerGlobal', { value: undefined });
tab2.documentGlobal = window;
const foreign = makeTab({ 'zen-workspace-id': 'a' });
Object.defineProperty(foreign, 'ownerGlobal', { value: {} });
await refused('zen.tabs.move', { workspaceId: 'a', tabIds: [foreign.id] });
await refused('zen.tabs.move', { folderId: child.id, tabIds: [tab2.id, 999999] }, 'TAB_NOT_FOUND');
await refused('zen.tabs.move', { folderId: child.id, tabIds: [tab2.id, tab2.id] });
await refused('zen.tabs.move', { folderId: child.id, tabIds: [0] });
await refused('zen.tabs.move', { folderId: child.id, tabIds: [tab2.id], workspaceId: 'a' });
tab2.setAttribute('zen-essential', 'true');
await refused('zen.tabs.move', { folderId: child.id, tabIds: [tab2.id] }, 'NOT_SUPPORTED');
delete tab2.attributes['zen-essential']; tab2.splitview = {};
await refused('zen.tabs.move', { folderId: child.id, tabIds: [tab2.id] }, 'NOT_SUPPORTED');
delete tab2.splitview;
const moved = await invoke('zen.tabs.move', { folderId: child.id, tabIds: [tab2.id] });
assert.equal(moved[0].folderId, child.id); assert.equal(moved[0].workspaceId, 'b'); assert.equal(moved[0].pinned, true);
await invoke('zen.tabs.move', { workspaceId: 'b', tabIds: [tab2.id] });
assert.equal(tab2.group, null, 'a tab can leave its folder without changing workspace');
await invoke('zen.tabs.move', { folderId: child.id, tabIds: [tab2.id] });
await invoke('zen.tabs.move', { workspaceId: 'a', tabIds: [tab2.id] });
assert.equal(tab2.group, null); assert.equal(tab2.getAttribute('zen-workspace-id'), 'a');
const nativeChild = root.querySelectorAll('zen-folder').find(item => item.id === child.id); nativeChild.isLiveFolder = true;
await refused('zen.folders.update', { folderId: child.id, name: 'No' }, 'NOT_SUPPORTED');
await refused('zen.folders.move', { folderId: folder.id, workspaceId: 'a' }, 'NOT_SUPPORTED');
nativeChild.isLiveFolder = false;
let deepest = child.id;
for (let level = 2; level < 5; level++) deepest = (await invoke('zen.folders.create', { name: 'Nested', parentId: deepest })).id;
await refused('zen.folders.create', { name: 'Too deep', parentId: deepest });
const created = await invoke('zen.workspaces.create', { name: 'New workspace' });
assert.equal(created.active, false); assert.equal(created.ready, true); assert.equal(window.gZenWorkspaces.activeWorkspace, 'a');
assert.ok(writes.some(item => item[0] === 'create-workspace' && item[1] === true));
await invoke('zen.workspaces.update', { workspaceId: 'a', name: 'Updated' });
assert.deepEqual(spaces.find(item => item.uuid === 'a').theme, { color: 'blue' });
assert.equal(spaces.find(item => item.uuid === 'a').containerTabId, 2);
await invoke('zen.workspaces.activate', { workspaceId: 'b' });
assert.equal(window.gZenWorkspaces.activeWorkspace, 'b');
const beforeCancel = writes.length;
await assert.rejects(core.invoke('zen.workspaces.create', { name: 'Cancelled' }, () => { throw Object.assign(new Error('Paused'), { code: 'CANCELLED' }); }), error => error.code === 'CANCELLED');
assert.equal(writes.length, beforeCancel);
console.log('ok Zen core: folders, hierarchy, workspace, membership, input validation and cancellation');

const registered = new Map(); const bridgeCalls = [];
registerZenTools({ registerTool(name, config, callback) { registered.set(name, { config, callback }); } }, {
  async call(method, params) { bridgeCalls.push({ method, params }); return { ok: true }; },
});
assert.equal(registered.size, 9);
const args = { windowId: 1, folderId: 'f', workspaceId: 'a', name: 'Name', tabIds: [1] };
for (const [name, tool] of registered) {
  await tool.callback(z.object(tool.config.inputSchema).parse(args));
  assert.ok(bridgeCalls.at(-1).method.startsWith('zen.'));
}
assert.equal(z.object(registered.get('zen_tab_move').config.inputSchema).safeParse({ tabIds: [-1] }).success, false);
assert.equal(z.object(registered.get('zen_workspace_create').config.inputSchema).safeParse({ name: '' }).success, false);
console.log('ok Zen MCP schemas and bridge forwarding');

const messages = [];
let reply = { ok: true, result: await invoke('zen.status') };
const bridgeContext = vm.createContext({
  crypto, AbortController, Promise, setTimeout, clearTimeout,
  browser: { runtime: { async sendMessage(destination, message) { messages.push({ destination, message }); if (reply instanceof Error) throw reply; return reply; } } },
});
vm.runInContext(source('../extension/zen.js'), bridgeContext);
assert.equal((await bridgeContext.FoxhandZen.status()).available, true);
assert.equal(messages.at(-1).destination, 'foxhand-zen-bridge@aodaruma.github.io');
reply = new Error('No receiving end');
assert.equal((await bridgeContext.FoxhandZen.status()).available, false);
await assert.rejects(bridgeContext.FoxhandZen.invoke('zen.workspaces.query', {}), error => error.code === 'NOT_SUPPORTED');
reply = { ok: true, result: { protocol: 2, available: true, isZen: true, features: { folders: true, workspaces: true }, methods: [] } };
assert.equal((await bridgeContext.FoxhandZen.status()).available, false);
reply = { ok: true, result: { protocol: 1, available: true, isZen: false, features: { folders: true, workspaces: true }, methods: [] } };
assert.equal((await bridgeContext.FoxhandZen.status()).available, false);
const controller = new AbortController(); controller.abort();
await assert.rejects(bridgeContext.FoxhandZen.status(controller.signal), error => error.code === 'CANCELLED');
await assert.rejects(bridgeContext.FoxhandZen.invoke('eval', {}), error => error.code === 'UNKNOWN_METHOD');
console.log('ok ordinary extension transport: absent bridge, version mismatch, false identity and cancellation');

const listeners = [];
const forwarded = [];
const companionContext = vm.createContext({
  browser: {
    runtime: { onMessageExternal: { addListener(fn) { listeners.push(fn); } } },
    foxhandZen: { async invoke(...args) { forwarded.push(args); return { ok: true }; }, async cancel(id) { forwarded.push(['cancel', id]); } },
  },
});
vm.runInContext(source('../zen-bridge/background.js'), companionContext);
const request = { type: 'foxhand-zen', protocol: 1, id: 'test-1', method: 'zen.status', params: {} };
assert.equal((await listeners[0](request, { id: 'evil@example.com', url: 'moz-extension://evil/background.html' })).ok, false);
assert.equal((await listeners[0](request, { id: 'foxhand@aodaruma.github.io', url: 'https://example.com/' })).ok, false);
assert.equal(forwarded.length, 0);
const sender = { id: 'foxhand@aodaruma.github.io', url: 'moz-extension://fork/background.html' };
assert.equal((await listeners[0]({ ...request, protocol: 2 }, sender)).ok, false);
assert.equal((await listeners[0](request, sender)).ok, true); assert.equal(forwarded.length, 1);
assert.equal((await listeners[0]({ ...request, cancel: true }, sender)).ok, true); assert.equal(forwarded.at(-1)[0], 'cancel');
console.log('ok companion sender restrictions and fixed request envelope');

const event = () => { const listeners = []; return { addListener(fn) { listeners.push(fn); }, fire(...args) { listeners.forEach(fn => fn(...args)); }, listeners }; };
const nativeMessages = [];
const nativePort = { onMessage: event(), onDisconnect: event(), postMessage(message) { nativeMessages.push(message); } };
const internalMessages = event();
const persisted = { mcpToken: 'test-token-for-isolated-vm-only', mcpPaused: false };
const companionRequests = [];
let deferOperation;
const backgroundBrowser = {
  runtime: {
    id: 'foxhand@aodaruma.github.io',
    getManifest: () => ({ version: '0.5.9' }), getURL: (part = '') => 'moz-extension://foxhand/' + part,
    getBrowserInfo: async () => ({ name: 'Firefox', version: '160.0.1', zen: { version: '1.24.3b' } }), getPlatformInfo: async () => ({ os: 'win' }),
    connectNative: () => nativePort, onMessage: internalMessages,
    async sendMessage(destination, message) {
      companionRequests.push(message);
      if (message.cancel) return { ok: true };
      if (message.method === 'zen.status') return { ok: true, result: await invoke('zen.status') };
      if (deferOperation) return new Promise(resolve => { deferOperation.resolve = resolve; });
      return { ok: true, result: [] };
    },
  },
  i18n: { getMessage: key => key },
  storage: { local: { get: async () => ({ ...persisted }), set: async value => Object.assign(persisted, value) } },
  tabs: { query: async () => [], onUpdated: event(), onRemoved: event(), onActivated: event() },
};
const backgroundContext = vm.createContext({
  browser: backgroundBrowser, crypto, URL, Promise, AbortController, AbortSignal, Uint8Array,
  setTimeout, clearTimeout, setInterval, console: { log() {} },
});
vm.runInContext(source('../extension/zen.js'), backgroundContext);
vm.runInContext(source('../extension/background.js'), backgroundContext);
const waitUntil = async predicate => {
  for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), 'VM response did not arrive');
};
await waitUntil(() => nativeMessages.some(message => message.hello));
assert.ok(nativeMessages.find(message => message.hello).hello.capabilities.includes('zen.tabs.move'));
nativePort.onMessage.fire({ hostStatus: { version: '0.5.9', protocol: 2, listening: true } });
nativePort.onMessage.fire({ id: 'command-1', method: 'zen.workspaces.query', params: {} });
await waitUntil(() => nativeMessages.some(message => message.id === 'command-1'));
assert.equal(nativeMessages.find(message => message.id === 'command-1').ok, true);
const settings = { id: 'foxhand@aodaruma.github.io', url: 'moz-extension://foxhand/options.html' };
const setPaused = async paused => {
  const results = await Promise.all(internalMessages.listeners.map(fn => fn({ type: 'set-paused', paused }, settings)));
  assert.ok(results.some(result => result?.paused === paused));
};
await setPaused(true);
const requestCount = companionRequests.length;
nativePort.onMessage.fire({ id: 'command-2', method: 'zen.workspaces.create', params: { name: 'Must not run' } });
await waitUntil(() => nativeMessages.some(message => message.id === 'command-2'));
assert.equal(nativeMessages.find(message => message.id === 'command-2').error.code, 'PAUSED');
assert.equal(companionRequests.length, requestCount, 'paused command must never reach the privileged bridge');
await setPaused(false);
deferOperation = {};
nativePort.onMessage.fire({ id: 'command-3', method: 'zen.workspaces.create', params: { name: 'Queued' } });
await waitUntil(() => typeof deferOperation.resolve === 'function');
await setPaused(true);
await waitUntil(() => companionRequests.some(message => message.cancel));
await waitUntil(() => nativeMessages.some(message => message.id === 'command-3'));
assert.equal(nativeMessages.find(message => message.id === 'command-3').error.code, 'CANCELLED');
deferOperation.resolve({ ok: true, result: {} });
console.log('ok actual background pause gate and in-flight companion cancellation');
