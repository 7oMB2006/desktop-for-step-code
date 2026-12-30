import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanDesktopUsage } from './usage-overview.mjs';
import { migrateUsage, readUsage, recoverUsage } from './usage-ledger-overview.mjs';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { reconcileStepPageServers, prepareStepPageServers, stepPageWorkbenchAccess, validStepPageKey, STEPPAGE_SERVER } from './steppage-config.mjs';
import { assertHistoryUnchanged, prepareSelectedSessionCopy, readHistorySource, readSessionHistory, stageSessionMove } from './session-history.mjs';
import { createDesktopSessionSearch } from './session-search.mjs';
import { projectInstructionsInput, projectInstructionsSnippetCandidate } from './project-instructions.mjs';
import { createCompactionConfiguration } from './compaction-configuration.mjs';
import { createSubagentDefinitions } from './subagent-definitions.mjs';

// Management lives in a separate process so Step globals never enter Electron.
const root = dirname(fileURLToPath(import.meta.url));
const desktopAuth = Boolean(process.env.STEPCODE_DESKTOP_AUTH_PATH);
const upstream = await import(pathToFileURL(join(root, 'step/dist/bundle/index.js')).href);
const authPath = process.env.STEPCODE_AUTH_PATH;
const sessions = process.env.STEP_CODING_AGENT_SESSION_DIR;
const agentDir = process.env.STEP_CODING_AGENT_DIR;
const subagentDefinitions = createSubagentDefinitions(upstream, process.env.STEPCODE_STORAGE_ROOT_DIR, agentDir);
const compactionConfiguration = createCompactionConfiguration(upstream, process.env.STEPCODE_STORAGE_ROOT_DIR, process.env);
const sessionSearch = createDesktopSessionSearch(upstream, { storageRoot: process.env.STEPCODE_STORAGE_ROOT_DIR, agentDir, sessions,
  projectInput: projectInstructionsInput, projectedSnippet: projectInstructionsSnippetCandidate });
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let login;
let stepModelCache;
let usageMigration;
const usageRoot = process.env.STEPCODE_DESKTOP_USAGE_ROOT;
const prepareUsage = () => {
  if (!usageRoot || !sessions) return;
  usageMigration ??= migrateUsage(usageRoot, sessions).catch(error => {
    usageMigration = undefined;
    throw error;
  });
  return usageMigration;
};
let sessionListing;
let usageScan;
const scanProjectUsage = project => {
  if (!sessions || !agentDir) throw new Error('Desktop usage requires an isolated profile');
  if (usageScan) {
    if (usageScan.project === project) return usageScan.result;
    throw new Error('A usage scan is already in progress');
  }
  const cache = join(agentDir, 'desktop-project-usage-cache');
  const result = scanDesktopUsage(upstream, sessions, cache, new Date(), project).finally(() => { usageScan = undefined; });
  usageScan = { project, result };
  return result;
};
function listDesktopSessions() {
  if (!sessions) return Promise.reject(new Error('Desktop sessions require an isolated profile'));
  return sessionListing ??= (async () => {
    // A timed-out caller cannot start another scan while either tree is still reading.
    const results = await Promise.allSettled([
      upstream.SessionManager.listAll(sessions),
      upstream.SessionManager.listAll(join(sessions, 'imported')),
    ]);
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    return results.flatMap(result => result.value).sort((a, b) => new Date(b.modified) - new Date(a.modified))
      .map(({ allMessagesText, ...session }) => session);
  })().finally(() => { sessionListing = undefined; });
}
const safeMcp = servers => Object.fromEntries(Object.entries(servers).map(([name, item]) => [name, {
  command: item.command, args: item.args, cwd: item.cwd, url: item.url, enabled: item.enabled !== false,
  configuredSecrets: [...Object.keys(item.env ?? {}), ...Object.keys(item.http_headers ?? {})],
}]));
async function dispatch(message) {
  switch (message.type) {
    case 'subagent_definitions': return subagentDefinitions.list();
    case 'save_subagent_definition': return subagentDefinitions.save(message.input, message.models, message.context);
    case 'remove_subagent_definition': return subagentDefinitions.remove(message.input);
    case 'prepare_resident_plugins': {
      if (!agentDir || !process.env.STEPCODE_STORAGE_ROOT_DIR || !upstream.ensureBuiltinPluginsInstalled)
        throw new Error('Resident plugin preparation requires the bound Windows runtime');
      // A corrupt marker is not permission to reinstall previously removed plugins.
      const marker = await readFile(join(process.env.STEPCODE_STORAGE_ROOT_DIR, 'plugins/.stepcode-preinstalled'), 'utf8')
        .catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (marker !== undefined) {
        const ids = JSON.parse(marker);
        if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('Invalid builtin plugin marker');
      }
      await upstream.ensureBuiltinPluginsInstalled();
      return null;
    }
    case 'compaction_settings': return compactionConfiguration.read();
    case 'save_compaction_settings': return compactionConfiguration.save(message.update);
    case 'session_search': return sessionSearch.query(message.query);
    case 'cancel_session_search': sessionSearch.cancel(message.queryId); return null;
    case 'steppage_workbench_access':
      return stepPageWorkbenchAccess(upstream.readGlobalStepConfig().mcp_servers ?? {}, message.bundlePath);
    case 'steppage_workbench_key': {
      if (!agentDir || !validStepPageKey(message.key)) return { ok: false, issue: 'authorization' };
      let issue;
      upstream.updateGlobalMcpConfig(process.env, servers => {
        const access = stepPageWorkbenchAccess(servers, message.bundlePath);
        if (access.issue && access.issue !== 'authorization') {
          issue = access.issue;
          return servers;
        }
        const server = servers[STEPPAGE_SERVER];
        return { ...servers, [STEPPAGE_SERVER]: { ...server, env: { ...server.env, STEPFUN_API_KEY: message.key.trim() } } };
      });
      return issue ? { ok: false, issue } : { ok: true, value: null };
    }
    case 'prepare_steppage':
    case 'reconcile_steppage': {
      if (!agentDir || !process.env.STEPCODE_STORAGE_ROOT_DIR || typeof message.bundlePath !== 'string')
        throw new Error('StepPage reconciliation requires an isolated profile');
      const reconcile = message.type === 'prepare_steppage' ? prepareStepPageServers : reconcileStepPageServers;
      if (message.type === 'prepare_steppage' && !existsSync(message.bundlePath)) throw new Error('Missing StepPage bundle');
      upstream.updateGlobalMcpConfig(process.env, servers => reconcile(servers, {
        nodePath: process.execPath, bundlePath: message.bundlePath,
        bundleExists: existsSync(message.bundlePath) && message.bundlePath !== message.rejectedBundlePath,
        rejectedBundlePath: message.rejectedBundlePath, homePath: message.homePath,
        desktopOnly: process.platform === 'darwin' && Boolean(message.homePath),
      }));
      return null;
    }
    case 'prepare_usage': {
      await prepareUsage();
      return null;
    }
    case 'usage_overview': {
      if (!sessions || !agentDir) throw new Error('Desktop usage requires an isolated profile');
      if (usageRoot) {
        await prepareUsage();
        const recovered = await recoverUsage(usageRoot);
        return readUsage(usageRoot, new Date(), recovered);
      }
      return scanDesktopUsage(upstream, sessions, join(agentDir, 'desktop-usage-cache'));
    }
    case 'project_usage': {
      if (typeof message.cwd !== 'string' || message.cwd.length > 4096 || !isAbsolute(message.cwd))
        throw new Error('Invalid usage project');
      return scanProjectUsage(message.cwd);
    }
    case 'cron_saved': {
      if (!agentDir || typeof message.cwd !== 'string' || !message.cwd.trim()) throw new Error('Invalid Cron project');
      const trusted = new upstream.ProjectTrustStore(agentDir).get(message.cwd) === true;
      if (!trusted) return { trusted: false, jobs: [] };
      const warnings = [];
      const store = new upstream.CronFileStore(join(message.cwd, '.stepcode/cron/tasks.json'), { warn: value => warnings.push(value) });
      const jobs = store.load();
      if (message.sessionOwned === true) {
        if (typeof upstream.desktopCronJobRevision !== 'function' || jobs.length > 500)
          throw new Error('Cron inventory is unavailable');
        return { trusted: true, incomplete: warnings.length > 0,
          jobs: jobs.map(job => ({ ...job, revision: upstream.desktopCronJobRevision(job) })) };
      }
      if (warnings.length) throw new Error('Cron storage is unavailable');
      return { trusted: true, jobs };
    }
    case 'project_is_trusted':
    case 'project_trust_state': {
      if (!agentDir || typeof message.cwd !== 'string' || !message.cwd.trim() || message.cwd.length > 32768)
        throw new Error('Desktop project trust requires an isolated profile and folder');
      return new upstream.ProjectTrustStore(agentDir).get(message.cwd) === true;
    }
    case 'has_remembered_full_access': {
      if (!agentDir || typeof message.cwd !== 'string' || !message.cwd.trim()
        || message.cwd.length > 32768 || typeof message.projectTrusted !== 'boolean')
        throw new Error('Invalid permission settings scope');
      const settings = upstream.createStepSettingsManager(message.cwd, agentDir, {
        configDirName: '.stepcode', projectTrusted: message.projectTrusted,
      }).getStepSettings();
      return settings.permissionPreset === 'full-access' && settings.fullAccessAcknowledged === true;
    }
    case 'trust_project': {
      if (!agentDir || typeof message.cwd !== 'string' || !message.cwd.trim())
        throw new Error('Desktop project trust requires an isolated profile and folder');
      const store = new upstream.ProjectTrustStore(agentDir);
      store.set(message.cwd, true);
      return { saved: true };
    }
    case 'session_options': {
      upstream.syncStepLoginProfileEndpoint(authPath);
      const settings = upstream.createStepSettingsManager(message.cwd, agentDir);
      const runtime = await upstream.ModelRuntime.create({
        authPath, modelsPath: join(dirname(authPath), 'models.json'), allowModelNetwork: false,
      });
      const registry = new upstream.ModelRegistry(runtime);
      const config = upstream.createStepProviderConfig({ authPath });
      const modelConfig = await readFile(join(dirname(authPath), 'models.json'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      const refreshModels = config.refreshModels;
      config.refreshModels = async context => {
        const key = context.credential ? createHash('sha256')
          .update(JSON.stringify([config.baseUrl, context.credential, modelConfig])).digest('hex') : undefined;
        const models = await refreshModels(context);
        // Upstream returns an empty baseline on discovery failure. Keep only this
        // process's last successful catalog for the exact same endpoint/credential.
        if (key && models.length && context.allowNetwork) stepModelCache = { key, models };
        return models.length || !key || stepModelCache?.key !== key ? models : stepModelCache.models;
      };
      // Registration schedules an offline refresh. Serialize it with explicit
      // discovery so a late offline pass cannot abort or replace network results.
      const refresh = runtime.refresh.bind(runtime);
      let pendingRefresh = Promise.resolve();
      runtime.refresh = options => {
        const result = pendingRefresh.then(() => refresh(options));
        pendingRefresh = result.catch(() => {});
        return result;
      };
      registry.registerProvider(upstream.STEP_PROVIDER_ID, config);
      try {
        await runtime.refresh({ allowNetwork: true, signal: AbortSignal.timeout(5000) });
      } catch { /* Keep the provider's local catalog when discovery is unavailable. */ }
      // Extended levels require explicit runtime model declarations.
      const available = registry.getAvailable();
      // Custom-provider availability must not suppress the official offline fallback.
      const catalog = available.some(model => model.provider === upstream.STEP_PROVIDER_ID) ? available
        : [...available, ...registry.getAll().filter(model => model.provider === upstream.STEP_PROVIDER_ID)];
      const official = upstream.STEP_PROVIDER_ID;
      const login = upstream.readStepLoginCredential(authPath);
      const plan = login?.type === 'oauth' && ['step', 'step_plan', 'step_plan_oversea'].includes(login.profile ?? 'step_plan');
      const models = catalog.filter(model => !plan || model.provider !== official || model.id !== 'step-5-preview').map(model => {
        const { id, provider, name, reasoning, thinkingLevelMap, input, contextWindow, maxTokens } = model;
        return {
          id, provider, name, reasoning, input, contextWindow, maxTokens,
          // Keep the raw declaration separate from the composer defaults below.
          thinkingLevelMap: thinkingLevelMap ?? {},
          ...(!available.includes(model) ? { catalogFallback: true } : {}),
          thinkingLevels: reasoning ? ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].filter(level =>
            thinkingLevelMap?.[level] !== null && (!['xhigh', 'max', 'ultra'].includes(level) || thinkingLevelMap?.[level] !== undefined)) : ['off'],
        };
      });
      const provider = settings.getDefaultProvider() ?? upstream.STEP_DEFAULT_PROVIDER;
      const configured = settings.getDefaultModel();
      // v018 still defaults to Preview. Never migrate an explicit selection to another billing provider.
      const retired = provider === official && plan && (!configured || configured === 'step-5-preview');
      const id = retired ? 'step-5' : configured ?? upstream.STEP_DEFAULT_MODEL;
      const model = models.find(model => model.provider === provider && model.id === id)
        ?? (retired ? undefined : models[0])
        ?? { id, provider, name: id };
      const requested = settings.getDefaultThinkingLevel() ?? 'medium';
      const defaultsToHigh = model.provider === official && model.id === 'deepseek-v4.1-flash'
        && model.thinkingLevelMap?.off === 'none' && model.thinkingLevels?.includes('high');
      return {
        models,
        officialModel: model.provider === upstream.STEP_PROVIDER_ID,
        model, thinkingLevel: model.thinkingLevels?.includes(requested) ? requested
          : defaultsToHigh ? 'high' : model.thinkingLevels?.[0],
        permissionPreset: settings.getStepPermissionPreset() ?? upstream.resolveInitialStepPermissionPreset({
          initialPreset: upstream.readGlobalStepConfig().permissionPreset,
        }),
      };
    }
    case 'sessions': return listDesktopSessions();
    case 'session_history': return readSessionHistory(upstream, sessions, message.sessionPath, message.sessionId, undefined, message.cwd);
    case 'rename_session': {
      const { sessionPath, sessionId, name } = message;
      const { source } = await readHistorySource(upstream, sessions, sessionPath, sessionId);
      await assertHistoryUnchanged(sessions, sessionPath, source);
      const manager = upstream.SessionManager.open(source.canonical);
      if (manager.getSessionId() !== sessionId) throw new Error('History identity changed');
      manager.appendSessionInfo(name);
      return { name: manager.getSessionName() };
    }
    case 'stage_session_move': {
      try { return await stageSessionMove(upstream, sessions, message); }
      catch (error) {
        const reason = error.reason ?? error.message;
        return { error: /^attachment-(scope|format|invalid|missing|corrupt|limit)$/.test(reason)
          ? reason : error instanceof SyntaxError ? 'attachment-invalid' : 'attachment-storage' };
      }
    }
    case 'copy_selected_session': return prepareSelectedSessionCopy(upstream, sessions, message);
    case 'copy_session': {
      // Copy before starting an agent: restoring a cold original can append runtime metadata.
      const copy = upstream.SessionManager.forkFrom(message.sessionPath, message.cwd, sessions);
      const id = copy.getSessionId();
      // v0.1.5 appends lineage owned by the new copy; compare the copied source leaf.
      const sourceLeafId = copy.getBranch().findLast(entry => !(entry.type === 'custom'
        && entry.customType === 'step.usage_lineage' && entry.data?.sessionId === id))?.id ?? null;
      return { path: copy.getSessionFile(), id, leafId: copy.getLeafId(), sourceLeafId };
    }
    case 'settings': {
      const config = upstream.readGlobalStepConfig();
      const status = await upstream.getStepLoginStatus({ authPath });
      const credential = upstream.readStepLoginCredential(authPath);
      // The new CLI reports credential presence separately from the validation verdict.
      const loggedIn = (status.credentialConfigured ?? status.loggedIn) === true;
      const userId = loggedIn && typeof credential?.uid === 'string' && status.account === credential.uid.trim()
        ? credential.uid.trim().slice(0, 256) : undefined;
      return {
        account: { loggedIn, validity: status.validity, profile: status.profile, ...(userId ? { userId } : {}) },
        profiles: upstream.resolveStepLoginProfiles().map(({ id, title, description, credentialSource }) => ({ id, title, description, credentialSource })),
        mcp: safeMcp(config.mcp_servers ?? {}),
        skills: upstream.loadSkills({ cwd: message.cwd, agentDir, skillPaths: [], includeDefaults: true, configDirName: '.stepcode' }).skills.map(({ name, description, source }) => ({ name, description, source })),
      };
    }
    case 'mcp': {
      upstream.updateGlobalMcpConfig(process.env, servers => {
        if (message.config === null) { const next = { ...servers }; delete next[message.name]; return next; }
        const previous = servers[message.name] ?? {};
        const next = { ...previous, ...message.config };
        if (message.config.url) { delete next.command; delete next.args; }
        else { delete next.url; }
        delete next.configuredSecrets;
        if (message.secrets && Object.keys(message.secrets).length) next.env = { ...previous.env, ...message.secrets };
        return { ...servers, [message.name]: next };
      }); return null;
    }
    case 'login': {
      if (login) throw new Error('Login already in progress');
      const profile = upstream.resolveStepLoginProfiles().find(p => p.id === message.profile);
      if (!profile) throw new Error('Unknown login profile');
      login = new AbortController();
      try {
        let apiKey = message.key;
        let uid;
        let accountSession;
        if (profile.credentialSource === 'browser') {
          const credential = await upstream.loginStepOAuth({
            signal: login.signal,
            onAuth: ({ url }) => send({ type: 'auth_url', url }),
            onDeviceCode: () => {}, onPrompt: async () => '', onSelect: async () => undefined,
          }, { apiBaseUrl: profile.baseUrl, authBaseUrl: profile.authBaseUrl, env: process.env });
          apiKey = credential.access; uid = credential.uid;
          if (desktopAuth && message.includeSession && credential.login && upstream.buildStepLoginState
            && profile.authBaseUrl === upstream.resolveStepLoginProfiles({}).find(p => p.id === profile.id)?.authBaseUrl) {
            accountSession = upstream.buildStepLoginState(credential.login, profile.id);
          }
        }
        if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('API key is required');
        await upstream.writeStepLoginCredential({ authPath, profile: profile.id, apiKey, uid });
        stepModelCache = undefined;
        if (!desktopAuth) return null;
        const credentials = upstream.readDesktopAuthData();
        return message.includeSession ? { credentials, accountSession } : credentials;
      } finally { login = undefined; }
    }
    case 'refresh_allowance_credential': {
      const credential = message.credential;
      if (credential?.type !== 'oauth' || !['step_plan', 'step_plan_oversea'].includes(credential.profile ?? 'step_plan'))
        throw new Error('Unsupported allowance credential');
      const profile = upstream.resolveStepLoginProfiles().find(p => p.id === (credential.profile ?? 'step_plan'));
      if (!profile) throw new Error('Unknown allowance profile');
      const config = upstream.createStepProviderConfig({ authPath, apiBaseUrl: profile.baseUrl, authBaseUrl: profile.authBaseUrl });
      return { ...credential, ...await config.oauth.refreshToken(credential, AbortSignal.timeout(10000)) };
    }
    case 'cancel_login': login?.abort(); return null;
    case 'logout': stepModelCache = undefined; await upstream.logoutStepCredentials({ nativePath: authPath, legacyPath: process.env.STEPCODE_LEGACY_AUTH_PATH, env: process.env }); return desktopAuth ? upstream.readDesktopAuthData() : null;
    default: throw new Error('Unsupported management request');
  }
}
createInterface({ input: process.stdin }).on('close', () => { void sessionSearch.close(); }).on('line', async line => {
  let request;
  try { request = JSON.parse(line); const data = await dispatch(request); send({ id: request.id, type: 'response', success: true, data }); }
  catch (error) {
    const code = error instanceof Error && /^(?:compaction:(invalid|conflict|legacy|profile|unavailable)|subagent:(invalid|conflict|storage|unavailable|model-unavailable))$/u.test(error.message)
      ? error.message : `Management operation failed: ${request?.type ?? 'invalid request'}`;
    send({ id: request?.id, type: 'response', success: false, error: code });
  }
});
