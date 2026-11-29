import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchOrganizationBrowser, root } from './organization-browser.mjs';

const zen = process.argv.includes('--zen');
const expected = zen ? ['browser_info', 'container_query', 'zen_workspace_query', 'zen_folder_query'] : ['browser_info', 'container_query', 'tab_group_query'];
const fixture = await launchOrganizationBrowser({ browserPath: zen ? (process.env.ZEN || 'C:/Program Files/Zen Browser/zen.exe') : (process.env.FIREFOX || 'C:/Program Files/Mozilla Firefox/firefox.exe'), companion: zen });
const output = path.join(fixture.task, 'codex-cli-last-message.json');
const log = fs.createWriteStream(path.join(fixture.task, 'codex-cli.jsonl'));
console.log(`Codex CLI fixture ready at port ${fixture.port}`);
const args = [
  'exec', '--ignore-user-config', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check', '--json',
  '-C', root, '-o', output,
  '-c', `mcp_servers.foxhand_organization_test.url="${fixture.url}"`,
  '-c', 'mcp_servers.foxhand_organization_test.bearer_token_env_var="FOXHAND_TEST_TOKEN"',
  '-c', 'mcp_servers.foxhand_organization_test.startup_timeout_sec=20',
  '-c', `mcp_servers.foxhand_organization_test.enabled_tools=${JSON.stringify(expected)}`,
  ...expected.flatMap(tool => ['-c', `mcp_servers.foxhand_organization_test.tools.${tool}.approval_mode="approve"`]),
  `This is a read-only MCP connectivity test against a disposable browser profile. Use only foxhand_organization_test MCP tools. Call each of: ${expected.join(', ')}. Do not call shell or other tools. Do not create, modify or delete any browser data or files. Do not access page content, cookies, history or credentials. Return compact JSON with browser name/version, isZen, and tool names successfully called. Do not infer success without actual tool results.`,
];
const child = spawn(process.env.CODEX_BIN || 'codex.exe', args, {
  env: { ...process.env, FOXHAND_TEST_TOKEN: fixture.token, TEMP: path.join(fixture.task, 'tmp'), TMP: path.join(fixture.task, 'tmp') },
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.pipe(log, { end: false });
child.stderr.pipe(log, { end: false });
const timeout = setTimeout(() => child.kill(), 240000);
try {
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  console.log(`Codex CLI exit: ${code}`);
  log.end();
  await new Promise(resolve => log.once('finish', resolve));
  const calls = fs.readFileSync(path.join(fixture.task, 'codex-cli.jsonl'), 'utf8').split('\n').flatMap(line => {
    try { const event = JSON.parse(line); return event.type === 'item.completed' && event.item?.type === 'mcp_tool_call' ? [event.item] : []; }
    catch { return []; }
  });
  const successful = calls.filter(call => call.server === 'foxhand_organization_test' && call.status === 'completed' && !call.error).map(call => call.tool);
  assert.equal(code, 0, 'Codex CLI exited unsuccessfully');
  assert.ok(expected.every(tool => successful.includes(tool)), `Missing successful MCP calls: ${expected.filter(tool => !successful.includes(tool)).join(', ')}`);
  fs.writeFileSync(path.join(fixture.task, 'cli-results.json'), JSON.stringify({ ok: true, zen, successful }, null, 2));
  if (fs.existsSync(output)) console.log(fs.readFileSync(output, 'utf8'));
  console.log(`CLI result directory: ${fixture.task}`);
  if (code !== 0) process.exitCode = 1;
} finally { clearTimeout(timeout); if (!log.writableEnded) log.end(); await fixture.close(); }
