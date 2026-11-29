// Real MCP HTTP tools and real background.js; only browser APIs are mocked.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { McpHttp } from "../mcp-server/dist/http.js";
import { ExtensionBridge } from "../mcp-server/dist/bridge/bridge.js";
import { getMessage } from "./i18n-mock.mjs";

const manifest = JSON.parse(fs.readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
const source = fs.readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const TOKEN = "tab-groups-test-token-only";
const event = () => {
  const listeners = [];
  return { addListener: (fn) => listeners.push(fn), fire: (...args) => listeners.map((fn) => fn(...args)) };
};

async function fixture({ info = { name: "Firefox", vendor: "Mozilla", version: "160.0" }, api = true, permission = true, queryOnly = false } = {}) {
  const bridge = new ExtensionBridge({ cmdTimeoutMs: 1000 });
  const runtimeMessages = event(), incoming = event();
  const nativeReplies = new Map();
  const mutations = [];
  const tabs = [
    { id: 1, windowId: 1, groupId: -1 }, { id: 2, windowId: 1, groupId: -1 },
    { id: 3, windowId: 1, pinned: true, groupId: -1 }, { id: 4, windowId: 2, groupId: -1 },
    { id: 5, windowId: 1, splitViewId: 8, groupId: -1 }, { id: 6, windowId: 1, splitViewId: 8, groupId: -1 },
    { id: 7, windowId: 1, groupId: 10 },
  ].map((tab, index) => ({ index, pinned: false, active: index === 0, url: "https://example.com/", status: "complete", ...tab }));
  const groups = new Map([[10, { id: 10, windowId: 1, title: "Existing", color: "blue", collapsed: false }]]);
  const windows = new Map([1, 2, 3].map((id) => [id, { id, type: "normal", incognito: id === 3 }]));
  let nextGroup = 20, getHook;
  const getTab = async (id) => {
    if (getHook) await getHook(id);
    const tab = tabs.find((tab) => tab.id === id);
    if (!tab) throw new Error("No tab with id " + id);
    return { ...tab };
  };
  const getGroup = async (id) => {
    if (!groups.has(id)) throw new Error("No group with id " + id);
    return { ...groups.get(id) };
  };
  let resolveHello;
  const ready = new Promise((resolve) => { resolveHello = resolve; });
  const port = {
    onMessage: incoming, onDisconnect: event(), disconnect() {},
    postMessage(message) {
      if (message.hello) {
        bridge.connect({ send: (command) => incoming.fire(command) }, message.hello);
        resolveHello(message.hello);
      } else if (message.hostConfig) {
        bridge.setPaused(message.hostConfig.paused === true);
      } else if (message.id) {
        nativeReplies.get(message.id)?.(message);
        nativeReplies.delete(message.id);
        bridge.receive(message);
      } else {
        bridge.receive(message);
      }
    },
  };
  const storage = { mcpToken: TOKEN, mcpShowCursor: false };
  const browser = {
    i18n: { getMessage, getUILanguage: () => "en" },
    runtime: {
      id: manifest.browser_specific_settings.gecko.id, getManifest: () => manifest,
      getBrowserInfo: async () => info, getPlatformInfo: async () => ({ os: "win", arch: "x86-64" }),
      getURL: (path = "") => "moz-extension://test/" + path, onMessage: runtimeMessages,
      connectNative: () => port,
    },
    permissions: { contains: async () => permission },
    storage: { local: { get: async (keys) => Object.fromEntries(keys.filter((key) => key in storage).map((key) => [key, storage[key]])), set: async (values) => Object.assign(storage, values) } },
    tabs: {
      get: getTab,
      query: async (query = {}) => tabs.filter((tab) => Object.entries(query).every(([key, value]) => tab[key] === value)).map((tab) => ({ ...tab })),
      sendMessage: async () => ({}),
      onUpdated: event(), onRemoved: event(), onActivated: event(),
      ...(api ? {
        group: async (options) => {
          mutations.push({ method: "group", options: structuredClone(options) });
          const id = options.groupId ?? nextGroup++;
          if (!groups.has(id)) groups.set(id, { id, windowId: options.createProperties.windowId, title: "", color: "grey", collapsed: false });
          for (const tab of tabs) if (options.tabIds.includes(tab.id)) Object.assign(tab, { groupId: id, pinned: false });
          return id;
        },
        ungroup: async (ids) => {
          mutations.push({ method: "ungroup", ids: [...ids] });
          for (const tab of tabs) if (ids.includes(tab.id)) tab.groupId = -1;
        },
      } : {}),
    },
    ...(api ? {
      tabGroups: {
        get: getGroup,
        query: async (query) => [...groups.values()].filter((group) => Object.entries(query).every(([key, value]) => group[key] === value)),
        update: async (id, properties) => {
          await getGroup(id);
          mutations.push({ method: "update", id, properties: structuredClone(properties) });
          Object.assign(groups.get(id), properties);
          return { ...groups.get(id) };
        },
        move: async (id, properties) => {
          await getGroup(id);
          mutations.push({ method: "move", id, properties: structuredClone(properties) });
          if (properties.windowId !== undefined) groups.get(id).windowId = properties.windowId;
          return { ...groups.get(id) };
        },
      },
    } : {}),
    windows: { get: async (id) => { if (!windows.has(id)) throw new Error("No window"); return windows.get(id); } },
    downloads: { onChanged: event() },
    browserAction: { setBadgeText() {}, setBadgeBackgroundColor() {}, setTitle() {} },
  };
  if (queryOnly && browser.tabGroups) {
    for (const method of ["get", "update", "move"]) delete browser.tabGroups[method];
    delete browser.tabs.group;
    delete browser.tabs.ungroup;
  }
  const context = vm.createContext({ browser, console: { log() {} }, crypto: globalThis.crypto, URL, Uint8Array, AbortController, AbortSignal, setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout, setInterval: (...args) => setInterval(...args).unref() });
  vm.runInContext(source, context);
  const hello = await ready;
  incoming.fire({ hostStatus: { version: manifest.version, protocol: hello.protocol, listening: true } });
  const ownPage = { id: browser.runtime.id, url: "moz-extension://test/options.html" };
  const pause = async (paused) => { await Promise.all(runtimeMessages.fire({ type: "set-paused", paused }, ownPage)); };
  let sequence = 0;
  const native = (method, params = {}) => new Promise((resolve) => {
    const id = "test-" + ++sequence;
    nativeReplies.set(id, resolve);
    incoming.fire({ id, method, params });
  });
  return { bridge, hello, browser, tabs, groups, mutations, native, pause, incoming, setGetHook: (fn) => { getHook = fn; } };
}

const f = await fixture();
const http = new McpHttp(f.bridge);
let assertions = 0;
function check(name, value) { assert.ok(value, name); assertions++; console.log("ok   " + name); }
let requestId = 0;
async function rpc(method, params) {
  const response = await fetch(http.status.url, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
  });
  const body = await response.text();
  const frame = body.match(/^data: (.*)$/m);
  return JSON.parse(frame ? frame[1] : body);
}
const tool = async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).result;
const resultText = (result) => result?.content?.[0]?.text ?? "";
const data = (result) => JSON.parse(resultText(result));
const denied = (result, pattern = /INVALID_PARAMS/) => result?.isError === true && pattern.test(resultText(result));

try {
  await http.apply({ port: 21500 + Math.floor(Math.random() * 1000), bind: "127.0.0.1", token: TOKEN, confirmDestructive: true, cmdTimeoutMs: 1000, allowWsl: false });
  check("HTTP server listens on loopback", http.status.listening);
  check("hello advertises all supported tab-group methods", ["query", "group", "update", "move", "ungroup"].every((method) => f.hello.capabilities.includes("tabGroups." + method)));
  const listed = (await rpc("tools/list", {})).result.tools;
  check("real MCP lists the five group tools", ["tab_group_query", "tab_group", "tab_group_update", "tab_group_move", "tab_ungroup"].every((name) => listed.some((tool) => tool.name === name)));
  check("query finds the existing group", data(await tool("tab_group_query", { windowId: 1, color: "blue" }))[0].id === 10);
  check("query by group id returns only that group", data(await tool("tab_group_query", { groupId: 99 })).length === 0);
  check("tab_query filters group id", data(await tool("tab_query", { groupId: 10 })).map((tab) => tab.id).join() === "7");
  check("tab_query exposes group id", data(await tool("tab_query", { groupId: -1 })).every((tab) => tab.groupId === -1));

  let count = f.mutations.length;
  check("mixed windows rejected before mutation", denied(await tool("tab_group", { tabIds: [1, 4] })) && f.mutations.length === count);
  check("pinned tab rejected before mutation", denied(await tool("tab_group", { tabIds: [1, 3] })) && f.mutations.length === count && f.tabs.find((tab) => tab.id === 3).pinned);
  check("allowUnpin needs MCP confirmation", denied(await tool("tab_group", { tabIds: [3], allowUnpin: true }), /confirm:true/) && f.mutations.length === count);
  check("native unpin path also enforces confirmation", (await f.native("tabGroups.group", { tabIds: [3], allowUnpin: true })).error?.code === "INVALID_PARAMS" && f.mutations.length === count);
  check("duplicate ids rejected", denied(await tool("tab_group", { tabIds: [1, 1] })) && f.mutations.length === count);
  check("missing tab rejected before mutation", denied(await tool("tab_group", { tabIds: [1, 999] }), /TAB_NOT_FOUND/) && f.mutations.length === count);
  check("split view requires both tab ids", denied(await tool("tab_group", { tabIds: [5] }), /missing tab ids: 6/) && f.mutations.length === count);
  check("target window mismatch rejected", denied(await tool("tab_group", { tabIds: [1], windowId: 2 })) && f.mutations.length === count);
  check("groupId/windowId ambiguity rejected by MCP", denied(await tool("tab_group", { tabIds: [1], groupId: 10, windowId: 1 })) && f.mutations.length === count);
  check("native integer validation rejects string id", (await f.native("tabGroups.group", { tabIds: ["1"] })).error?.code === "INVALID_PARAMS" && f.mutations.length === count);

  const created = data(await tool("tab_group", { tabIds: [1, 2] }));
  check("group creates in the tabs' own window", created.groupId === 20 && f.mutations.at(-1).options.createProperties.windowId === 1);
  check("group adds an explicitly unpinned tab to existing group", data(await tool("tab_group", { tabIds: [3], groupId: created.groupId, allowUnpin: true, confirm: true })).groupId === created.groupId && !f.tabs.find((tab) => tab.id === 3).pinned);
  count = f.mutations.length;
  check("regrouping existing grouped tabs needs confirm", denied(await tool("tab_group", { tabIds: [7], groupId: created.groupId }), /confirm:true/) && f.mutations.length === count);
  check("confirmed regrouping succeeds", data(await tool("tab_group", { tabIds: [7], groupId: created.groupId, confirm: true })).groupId === created.groupId);
  check("complete split view may be grouped", data(await tool("tab_group", { tabIds: [5, 6] })).groupId === 21);
  check("update preserves omitted properties", data(await tool("tab_group_update", { groupId: created.groupId, title: "Research", collapsed: true })).title === "Research" && f.groups.get(created.groupId).color === "grey");
  count = f.mutations.length;
  check("empty update rejected", denied(await tool("tab_group_update", { groupId: 20 })) && f.mutations.length === count);
  check("unknown color rejected by native boundary", (await f.native("tabGroups.update", { groupId: 20, color: "unknown" })).error?.code === "INVALID_PARAMS" && f.mutations.length === count);
  check("negative group id rejected by MCP schema", (await tool("tab_group_update", { groupId: -1, title: "No" })).isError === true && f.mutations.length === count);
  check("moving to a private window rejected", denied(await tool("tab_group_move", { groupId: 20, index: -1, windowId: 3 })) && f.mutations.length === count);
  check("negative index below -1 rejected by native boundary", (await f.native("tabGroups.move", { groupId: 20, index: -2 })).error?.code === "INVALID_PARAMS" && f.mutations.length === count);
  check("explicit cross-window group move succeeds", data(await tool("tab_group_move", { groupId: 20, index: -1, windowId: 2 })).windowId === 2 && f.mutations.at(-1).properties.index === -1);
  count = f.mutations.length;
  check("ungroup requires MCP confirmation", denied(await tool("tab_ungroup", { tabIds: [1] }), /confirm:true/) && f.mutations.length === count);
  check("ungroup also requires native confirmation", (await f.native("tabGroups.ungroup", { tabIds: [1] })).error?.code === "INVALID_PARAMS" && f.mutations.length === count);
  check("ungroup keeps tabs open", data(await tool("tab_ungroup", { tabIds: [1, 2], confirm: true })).ungrouped.length === 2 && f.tabs.find((tab) => tab.id === 1).groupId === -1);

  await f.pause(true);
  count = f.mutations.length;
  check("pause blocks MCP group actions", denied(await tool("tab_group_update", { groupId: 20, title: "Blocked" }), /PAUSED/) && f.mutations.length === count);
  check("pause blocks native group reads", (await f.native("tabGroups.query")).error?.code === "PAUSED");
  await f.pause(false);
  let release, reached;
  const waiting = new Promise((resolve) => { reached = resolve; });
  f.setGetHook(async () => { reached(); await new Promise((resolve) => { release = resolve; }); });
  const pending = f.native("tabGroups.group", { tabIds: [1] });
  await waiting;
  await f.pause(true);
  release();
  check("pause during preflight prevents mutation", (await pending).error?.code === "PAUSED" && f.mutations.length === count);
  f.setGetHook(null);
  await f.pause(false);
  // A direct bridge cancellation avoids depending on HTTP client cancellation timing.
  const signalCommand = await (async () => {
    let command;
    const link = { send: (message) => { command = message; f.incoming.fire(message); } };
    f.bridge.connect(link, f.hello);
    let unblock, entered;
    const gate = new Promise((resolve) => { entered = resolve; });
    f.setGetHook(async () => { entered(); await new Promise((resolve) => { unblock = resolve; }); });
    const controller = new AbortController();
    const result = f.bridge.call("tabGroups.group", { tabIds: [1] }, { signal: controller.signal }).catch((error) => error);
    await gate;
    controller.abort();
    unblock();
    f.setGetHook(null);
    const error = await result;
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { error, command };
  })();
  check("cancellation during preflight prevents mutation", signalCommand.error.code === "CANCELLED" && signalCommand.command.cancel !== undefined && f.mutations.length === count);

  const zenInfo = { name: "Firefox", version: "160", zen: { version: "1.24.3b" } };
  for (const [name, options] of [["missing APIs", { api: false }], ["permission denied", { permission: false }], ["Zen missing query API", { info: zenInfo, api: false }], ["Zen permission denied", { info: zenInfo, permission: false }]]) {
    const unsupported = await fixture(options);
    check(name + " is absent from advertised capabilities", !unsupported.hello.capabilities.some((method) => method.startsWith("tabGroups.")));
    check(name + " is rejected at native boundary", (await unsupported.native("tabGroups.group", { tabIds: [1] })).error?.code === "NOT_SUPPORTED" && unsupported.mutations.length === 0);
    unsupported.bridge.disconnect();
  }
  for (const [name, options] of [["Zen name", { info: { name: "Zen Browser", version: "160" } }], ["Zen reporting Firefox", { info: zenInfo }], ["Zen with query API only", { info: zenInfo, queryOnly: true }]]) {
    const readonly = await fixture(options);
    const readonlyHttp = new McpHttp(readonly.bridge);
    try {
      check(name + " advertises only the group query capability", readonly.hello.capabilities.filter(method => method.startsWith("tabGroups.")).join() === "tabGroups.query");
      const environment = await readonly.native("browser.info");
      check(name + " reports read-only fallback without a companion", environment.result?.features.tabGroups.supported === true && environment.result?.features.tabGroups.readOnly === true && environment.result?.features.zenFolders.supported === false);
      check(name + " can query existing folders", (await readonly.native("tabGroups.query", { groupId: 10 })).result?.[0]?.title === "Existing");
      check(name + " can read group members", (await readonly.native("tabs.query", { groupId: 10 })).result?.map(tab => tab.id).join() === "7");
      for (const method of ["group", "update", "move", "ungroup"]) {
        const result = await readonly.native("tabGroups." + method, { tabIds: [7], groupId: 10, title: "Blocked", index: -1, allowUnpin: true, confirm: true });
        check(name + " refuses native " + method, result.error?.code === "NOT_SUPPORTED" && readonly.mutations.length === 0);
      }
      await readonlyHttp.apply({ port: 23000 + Math.floor(Math.random() * 1000), bind: "127.0.0.1", token: TOKEN, confirmDestructive: true, cmdTimeoutMs: 1000, allowWsl: false });
      const response = await fetch(readonlyHttp.status.url, {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + TOKEN },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      const body = await response.text();
      const frame = body.match(/^data: (.*)$/m);
      const names = JSON.parse(frame ? frame[1] : body).result.tools.map(tool => tool.name);
      check(name + " MCP exposes query and hides every mutator", names.includes("tab_group_query") && ["tab_group", "tab_group_update", "tab_group_move", "tab_ungroup"].every(tool => !names.includes(tool)));
      for (const [method, api] of [["tabGroups.query", readonly.browser.tabGroups], ["tabs.query", readonly.browser.tabs]]) {
        let entered, release;
        const waiting = new Promise(resolve => { entered = resolve; });
        const originalQuery = api.query;
        api.query = async query => { api.query = originalQuery; entered(); await new Promise(resolve => { release = resolve; }); return originalQuery(query); };
        const pending = readonly.native(method, { groupId: 10 });
        await waiting;
        await readonly.pause(true);
        release();
        check(name + " withholds " + method + " when paused during read", (await pending).error?.code === "PAUSED");
        api.query = originalQuery;
        await readonly.pause(false);
      }
      await readonly.pause(true);
      check(name + " keeps Pause AI on fallback reads", (await readonly.native("tabGroups.query")).error?.code === "PAUSED");
    } finally { readonly.bridge.disconnect(); await readonlyHttp.stop(); }
  }
  console.log(`Passed ${assertions} tab-group checks.`);
} finally {
  f.bridge.disconnect();
  await http.stop();
}
