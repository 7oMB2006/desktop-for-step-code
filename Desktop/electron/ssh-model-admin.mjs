// Run only in the isolated Step environment. The parent receives public status, never auth data.
import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = process.env.STEPCODE_STORAGE_ROOT_DIR;
const authPath = join(root, 'auth.json');
const modelsPath = join(root, 'models.json');
const custom = 'dfsc-ssh-api';
const identity = /^[\w./:-]{1,128}$/;
const abort = new AbortController();
process.umask(0o077);
process.on('disconnect', () => abort.abort());
process.on('SIGTERM', () => abort.abort());

async function checkStorage() {
  const dir = await lstat(root);
  if (!dir.isDirectory() || await realpath(root) !== root || dir.uid !== process.getuid() || (dir.mode & 0o077)
    || authPath !== process.env.STEPCODE_AUTH_PATH || process.env.STEPCODE_LEGACY_AUTH_PATH !== join(root, 'legacy-auth.json'))
    throw new Error('Invalid storage');
  for (const name of ['auth.json', 'legacy-auth.json', 'models.json', 'step-login.json', 'config.toml']) {
    const item = await lstat(join(root, name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (item && (!item.isFile() || item.nlink !== 1 || item.uid !== process.getuid() || (item.mode & 0o077) || item.size > 4194304))
      throw new Error('Invalid profile file');
  }
}

function apiSettings({ baseUrl, api, models }) {
  if (typeof baseUrl !== 'string' || baseUrl.length > 1024 || /[\s\\?#]/.test(baseUrl)
    || !['openai-completions', 'openai-responses', 'anthropic-messages'].includes(api)
    || !Array.isArray(models) || !models.length || models.length > 100 || new Set(models).size !== models.length
    || !models.every(id => typeof id === 'string' && identity.test(id))) throw new Error('Invalid API settings');
  const url = new URL(baseUrl);
  if (url.username || url.password || !(url.protocol === 'https:' ||
    url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) throw new Error('Invalid endpoint');
  return { api, baseUrl: url.href.replace(/\/+$/, ''), models };
}

async function saveProviders(doc, providers) {
  const temp = `${modelsPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify({ ...doc, providers }, null, 2), { flag: 'wx', mode: 0o600 });
    await rename(temp, modelsPath);
  } finally { await unlink(temp).catch(() => {}); }
}

async function dispatch(request) {
  await checkStorage();
  const step = await import('./step/dist/bundle/index.js');
  const doc = JSON.parse(await readFile(modelsPath, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  }));
  const providers = doc?.providers ?? {};
  if (![doc, providers].every(value => value && typeof value === 'object' && !Array.isArray(value)))
    throw new Error('Invalid model configuration');
  const api = providers[custom];
  const settings = api && apiSettings({ ...api, models: api.models.map(m => m.id) });
  if (api && (Object.keys(api).some(k => !['api', 'baseUrl', 'models'].includes(k))
    || api.models.some(m => m.name !== m.id || Object.keys(m).some(k => k !== 'name' && k !== 'id'))))
    throw new Error('Unmanaged provider');
  const defaults = (provider, id, removing = false) => step.updateGlobalStepConfig(process.env, config => {
    if (!removing) return { ...config, defaultProvider: provider, defaultModel: id };
    if (config.defaultProvider !== provider) return config;
    const { defaultProvider, defaultModel, ...rest } = config;
    return rest;
  });
  const runtime = () => step.ModelRuntime.create({ authPath, modelsPath, allowModelNetwork: false });
  if (request.op === 'models.status') {
    const credential = step.readStepLoginCredential(authPath);
    const profile = credential?.profile;
    let config = {};
    try { config = step.readStepConfig(join(root, 'config.toml')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const { defaultProvider: provider, defaultModel: id } = config;
    return {
      ...(credential ? { step: profile === 'step_plan_oversea' ? profile :
        credential.type === 'oauth' && (!profile || profile === 'step' || profile === 'step_plan') ? 'step_plan' : 'api' } : {}),
      ...(settings ? { api: settings, ...(!step.readStoredCredential(custom, authPath)?.key ? { missingKey: true } : {}) } : {}),
      ...(typeof provider === 'string' && identity.test(provider) && typeof id === 'string' && identity.test(id)
        ? { active: { provider, id } } : {}),
    };
  }
  if (request.op === 'models.login') {
    if (step.readStepLoginCredential(authPath)) throw new Error('Sign out before switching accounts');
    const profile = step.resolveStepLoginProfiles({}).find(p => p.id === request.region && p.credentialSource === 'browser');
    if (!profile) throw new Error('Invalid region');
    const credential = await step.loginStepOAuth({
      signal: abort.signal,
      onAuth: ({ url }) => {
        const link = new URL(url);
        if (link.origin !== profile.authBaseUrl || link.pathname !== '/cli-login-remote') throw new Error('Invalid flow');
        process.send({ flowId: link.searchParams.get('flow_id') });
      },
    }, { apiBaseUrl: profile.baseUrl, authBaseUrl: profile.authBaseUrl, loginProfile: profile.id, env: {} });
    await checkStorage();
    abort.signal.throwIfAborted();
    if (!credential.access?.trim() || !await step.clearStepLoginState(process.env)) throw new Error('Cannot update login');
    await step.writeStepLoginCredential({ authPath, profile: profile.id, apiKey: credential.access, uid: credential.uid });
    if (credential.login && !await step.saveStepLoginState(step.buildStepLoginState(credential.login, profile.id), process.env))
      throw new Error('Could not save account session');
    defaults('step', 'step-5');
  } else if (request.op === 'models.save') {
    const next = apiSettings(request);
    if (typeof request.key !== 'string' || !/^[!-~]{1,8192}$/.test(request.key) || request.key.startsWith('!') || request.key.includes('$')
      || next.models.includes(request.key) || next.baseUrl.includes(request.key)
      || settings && (settings.baseUrl !== next.baseUrl || settings.api !== next.api))
      throw new Error('Invalid key or changed endpoint');
    // The native credential store is locked independently of models.json. Never
    // bind a previous key to a different endpoint, even if the second write fails.
    if (!settings && step.readStoredCredential(custom, authPath)) throw new Error('Unmanaged API credential');
    await saveProviders(doc, { ...providers, [custom]: { api: next.api, baseUrl: next.baseUrl,
      models: next.models.map(id => ({ id, name: id })) } });
    const registry = await runtime();
    await registry.login(custom, 'api_key', { prompt: async () => request.key, notify: () => {} });
    if (step.readStoredCredential(custom, authPath)?.key !== request.key) throw new Error('API key not saved');
    defaults(custom, next.models[0]);
  } else if (request.op === 'models.remove') {
    if (request.service === 'step') {
      await step.logoutStepCredentials({ nativePath: authPath, legacyPath: process.env.STEPCODE_LEGACY_AUTH_PATH, env: process.env });
      defaults('step', undefined, true);
    } else if (request.service === 'api' && settings) {
      await (await runtime()).logout(custom);
      const { [custom]: removed, ...remaining } = providers;
      await saveProviders(doc, remaining);
      defaults(custom, undefined, true);
    } else throw new Error('Unknown service');
  } else throw new Error('Unknown operation');
  return null;
}

process.once('message', async request => {
  let reply;
  try { reply = { ok: true, value: await dispatch(request) }; }
  catch { reply = { ok: false }; }
  if (process.connected) process.send(reply, () => { if (process.connected) process.disconnect(); });
});
