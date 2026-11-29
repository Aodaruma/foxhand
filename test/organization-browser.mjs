// Isolated real-browser fixture. The daily profile and its native host are never changed.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionId = 'webmcp-controller@hamb1y.github.io';
const uuid = 'b905cd55-e571-47ca-8a12-a6168f060e34';
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function until(fn, ms = 30000, label = 'condition') {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const result = await fn(); if (result) return result; }
    catch (error) { last = error; }
    await sleep(200);
  }
  throw new Error(`Timed out: ${label}${last ? `: ${last.message}` : ''}`);
}
async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
function valueOf(value) {
  if (!value || value.type === 'null' || value.type === 'undefined') return null;
  if (value.type === 'array') return (value.value || []).map(valueOf);
  if (value.type === 'object') return Object.fromEntries((value.value || []).map(([key, v]) => [typeof key === 'string' ? key : valueOf(key), valueOf(v)]));
  return value.value;
}
class Bidi {
  id = 0;
  pending = new Map();
  events = [];
  async open(url) {
    this.ws = new WebSocket(url);
    this.ws.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.method === 'log.entryAdded') this.events.push(message.params);
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.type === 'error') pending.reject(new Error(`${message.error}: ${message.message}`));
      else pending.resolve(message.result);
    };
    await new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = () => reject(new Error('BiDi unavailable')); });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`BiDi timeout: ${method}`)); }, 30000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(context, expression) {
    const result = await this.send('script.evaluate', { expression, target: { context }, awaitPromise: true, resultOwnership: 'none', serializationOptions: { maxObjectDepth: 12 } });
    if (result.type === 'exception') throw new Error(result.exceptionDetails?.text || 'Browser evaluation failed');
    return valueOf(result.result);
  }
  close() { this.ws?.close(); }
}

export async function launchOrganizationBrowser({ browserPath, companion = false, headful = false, extensionPath = path.join(root, 'extension') }) {
  if (process.platform !== 'win32') throw new Error('This fixture currently supports Windows native host registration');
  if (!fs.existsSync(browserPath)) throw new Error(`Browser executable not found: ${browserPath}`);
  if (!fs.existsSync(path.join(root, 'mcp-server/dist/host.js'))) throw new Error('Run npm run build before real-browser tests');
  const taskRoot = path.join(root, '.task');
  fs.mkdirSync(taskRoot, { recursive: true });
  const task = fs.mkdtempSync(path.join(taskRoot, 'organization-live-'));
  const profile = path.join(task, 'profile');
  const stage = path.join(task, 'extension');
  fs.mkdirSync(profile);
  fs.cpSync(extensionPath, stage, { recursive: true });
  const stagedManifest = JSON.parse(fs.readFileSync(path.join(stage, 'manifest.json'), 'utf8'));
  if (stagedManifest.browser_specific_settings?.gecko?.id !== extensionId) throw new Error('Unexpected extension ID in test fixture');
  const port = await freePort();
  const bidiPort = await freePort();
  const nativeName = `foxhand_organization_test_${process.pid}_${Date.now()}`;
  const key = `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${nativeName}`;
  const reg = (...args) => spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true });
  if (reg('query', key).status === 0) throw new Error('Refusing to overwrite an existing test registration');
  const background = path.join(stage, 'background.js');
  let stagedBackground = fs.readFileSync(background, 'utf8');
  const nativeSetting = "var NATIVE_HOST = 'webmcp_controller';";
  const portSetting = 'var DEFAULT_PORT = 8901;';
  if (stagedBackground.split(nativeSetting).length !== 2 || stagedBackground.split(portSetting).length !== 2) {
    throw new Error('Cannot isolate native host and port; refusing to launch the fixture');
  }
  stagedBackground = stagedBackground.replace(nativeSetting, `var NATIVE_HOST = '${nativeName}';`).replace(portSetting, `var DEFAULT_PORT = ${port};`);
  fs.writeFileSync(background, stagedBackground);
  const quoteBat = text => `"${text.replaceAll('%', '%%')}"`;
  const launcher = path.join(task, 'host.bat');
  fs.writeFileSync(launcher, `@echo off\r\n${quoteBat(process.execPath)} ${quoteBat(path.join(root, 'mcp-server/dist/host.js'))} %*\r\n`);
  const manifest = path.join(task, `${nativeName}.json`);
  fs.writeFileSync(manifest, JSON.stringify({ name: nativeName, description: 'Foxhand isolated integration test', path: launcher, type: 'stdio', allowed_extensions: [extensionId] }));
  const registered = reg('add', key, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f');
  if (registered.status !== 0) throw new Error(`Test native host registration failed: ${registered.stderr}`);
  const prefs = {
    'extensions.webextensions.uuids': JSON.stringify({ [extensionId]: uuid }),
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.homepage_override.mstone': 'ignore',
    'browser.aboutwelcome.enabled': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.reportingpolicy.firstRun': false,
    'privacy.userContext.enabled': true,
    'privacy.userContext.ui.enabled': true,
    'browser.tabs.groups.enabled': true,
    'zen.welcome-screen.seen': true,
    'devtools.console.stdout.chrome': true,
    'devtools.console.stdout.content': true,
  };
  if (companion) Object.assign(prefs, { 'extensions.experiments.enabled': true, 'xpinstall.signatures.required': false });
  fs.writeFileSync(path.join(profile, 'user.js'), Object.entries(prefs).map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n'));
  const env = { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1', LOCALAPPDATA: path.join(task, 'localappdata'), TEMP: path.join(task, 'tmp'), TMP: path.join(task, 'tmp') };
  fs.mkdirSync(env.TEMP, { recursive: true });
  const args = ['-no-remote', '-profile', profile, '--remote-debugging-port', String(bidiPort), '-remote-allow-system-access'];
  if (!headful) args.unshift('-headless');
  const browser = spawn(browserPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: !headful });
  let log = '';
  browser.stdout.on('data', data => { log = (log + data).slice(-6000); });
  browser.stderr.on('data', data => { log = (log + data).slice(-6000); });
  let bidi;
  async function close() {
    if (bidi) { try { await bidi.send('browser.close'); } catch {} bidi.close(); }
    if (browser.exitCode === null) { browser.kill(); await Promise.race([new Promise(resolve => browser.once('exit', resolve)), sleep(5000)]); }
    const removed = reg('delete', key, '/f');
    if (removed.status !== 0 && reg('query', key).status === 0) throw new Error(`Failed to clean up test registration: ${key}`);
    fs.writeFileSync(path.join(task, 'browser.log'), log);
  }
  try {
    await until(async () => {
      const candidate = new Bidi();
      try { await candidate.open(`ws://127.0.0.1:${bidiPort}/session`); bidi = candidate; return true; }
      catch { candidate.close(); return false; }
    }, 60000, 'browser debugger');
    await bidi.send('session.new', { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: 'ignore' } } } });
    await bidi.send('session.subscribe', { events: ['log.entryAdded'] });
    if (companion) await bidi.send('webExtension.install', { extensionData: { type: 'path', path: typeof companion === 'string' ? companion : path.join(root, 'zen-bridge') } });
    await bidi.send('webExtension.install', { extensionData: { type: 'path', path: stage } });
    const { context } = await bidi.send('browsingContext.create', { type: 'tab' });
    await bidi.send('browsingContext.navigate', { context, url: `moz-extension://${uuid}/popup.html`, wait: 'complete' });
    const evaluate = expression => bidi.evaluate(context, expression);
    const status = await until(async () => {
      const result = await evaluate('browser.runtime.sendMessage({type:"get-status"})');
      return result?.listening && result.port === port ? result : null;
    }, 30000, 'isolated MCP host');
    return { task, profile, port, url: status.url, token: status.token, browser, bidi, context, evaluate, close };
  } catch (error) { await close(); throw error; }
}
