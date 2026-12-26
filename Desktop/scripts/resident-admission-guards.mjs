import assert from 'node:assert/strict';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtemp, removeTestProfile } from './test-profile.mjs';

// Run in a separate tsx process against the same patched checkout used for packaging.
const source = resolve(process.argv[2] ?? '../Step-Code', 'packages/coding-agent/src');
const root = await mkdtemp(join(tmpdir(), 'dfsc-admission-guards-'));
try {
  Object.assign(process.env, {
    USERPROFILE: root, HOME: root, APPDATA: root, LOCALAPPDATA: root, STEP_CLIENT: 'desktop-for-step-code',
    STEPCODE_STORAGE_ROOT_DIR: root, STEP_CODING_AGENT_DIR: join(root, 'agent'),
  });
  const { allowResidentPluginHost, discoverStepMcpServers } = await import(pathToFileURL(join(source, 'step/mcp.ts')));
  const { ResidentProcessOwner } = await import(pathToFileURL(join(source, 'utils/resident-processes.ts')));
  const plugin = join(root, 'plugins/example');
  const sidecar = join(plugin, 'dfsc.host.json');
  const write = (file, value) => writeFile(file, JSON.stringify(value));
  // Only the async owner scope is needed for discovery. No Job or subprocess is created.
  const owner = Object.create(ResidentProcessOwner.prototype);
  const discover = () => owner.run(() => discoverStepMcpServers(root, false));
  const rejected = () => assert.rejects(discover, /Invalid hosted MCP declaration/);
  const descriptor = { schemaVersion: 1, hostApiVersion: 1, consumer: { kind: 'mcp-stdio', server: 'probe' } };
  await mkdir(plugin, { recursive: true });
  await write(join(plugin, 'step.plugin.json'), {
    id: 'example', version: '1.0.0', mcpServers: { probe: { command: process.execPath } },
  });
  await write(sidecar, descriptor);
  await rejected();
  allowResidentPluginHost(owner);
  assert.ok((await discover()).find(item => item.name === 'example__probe')?.residentHostHash);
  const { resolveStepConfigPath } = await import(pathToFileURL(join(source, 'step/config-toml.ts')));
  const project = join(root, 'project');
  const projectConfig = resolveStepConfigPath(process.env, project);
  await mkdir(resolve(projectConfig, '..'), { recursive: true });
  const trusted = () => owner.run(() => discoverStepMcpServers(project, true));
  await writeFile(projectConfig, '[mcp_servers.example__probe]\nenabled = false\n');
  assert.ok(!(await trusted()).some(item => item.name === 'example__probe'));
  assert.ok((await discover()).find(item => item.name === 'example__probe')?.residentHostHash);
  await writeFile(projectConfig, '[mcp_servers.example__probe]\ncommand = "node"\n');
  await assert.rejects(trusted, /Invalid hosted MCP declaration/);
  await writeFile(join(root, 'config.toml'), '[mcp_servers.example__probe]\nenabled = false\n');
  await assert.rejects(trusted, /Invalid hosted MCP declaration/);
  await writeFile(join(root, 'config.toml'), '');
  await unlink(sidecar);
  await rejected();
  await write(sidecar, { ...descriptor, capabilities: ['model.text'] });
  await rejected();
  await write(sidecar, descriptor);
  await writeFile(join(root, 'config.toml'), '[mcp_servers.example__probe]\ncommand = "node"\n');
  await rejected();
  await writeFile(join(root, 'config.toml'), '');
  const play = join(root, 'plugins/playwright');
  await mkdir(play);
  for (const args of [['@playwright/mcp@latest'], ['@playwright/mcp@latest', '--extra']]) {
    await write(join(play, 'step.plugin.json'), {
      id: 'playwright', version: '0.1.0', mcpServers: { playwright: { command: 'npx', args } },
    });
    const found = (await discover()).find(item => item.name === 'playwright__playwright');
    assert.equal(Boolean(found.legacyBuiltinPlaywright), args.length === 1);
  }
  const site = join(root, 'plugins/steppage');
  await mkdir(site);
  const siteManifest = {
    id: 'steppage', version: '1.1.0', mcpServers: { steppage: { command: 'steppage-mcp' } },
    provision: { command: 'steppage-mcp', installer: 'steppageInstaller', requiresEnv: ['STEPFUN_API_KEY'] },
  };
  const siteServer = async () => (await discover()).find(item => item.name === 'steppage__steppage');
  await write(join(site, 'step.plugin.json'), siteManifest);
  assert.equal(Boolean((await siteServer()).desktopStepPageSetupRequired), process.platform === 'win32');
  await writeFile(join(root, 'config.toml'), '[mcp_servers.steppage__steppage]\ncommand = "steppage-mcp"\n');
  assert.equal((await siteServer()).desktopStepPageSetupRequired, undefined);
  await writeFile(join(root, 'config.toml'), '[mcp_servers.steppage__steppage]\nenabled = false\n');
  assert.equal(await siteServer(), undefined);
  await writeFile(join(root, 'config.toml'), '');
  siteManifest.mcpServers.steppage.args = ['--custom'];
  await write(join(site, 'step.plugin.json'), siteManifest);
  assert.equal((await siteServer()).desktopStepPageSetupRequired, undefined);
  console.log('Resident owner, removal, replacement, StepPage, override and exact launcher guards passed');
} finally {
  await removeTestProfile(root);
}
