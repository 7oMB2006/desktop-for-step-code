import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { defaultCompactionConfiguration, validCompactionModelKey, validCompactionRatio, searchModes, summaryLevels, type RuntimeOptions,
  validateCompactionUpdate, type CompactionSettings } from '../src/compaction-settings';

interface UpstreamConfiguration {
  SettingsManager: { inMemory: () => { getCompactionTriggerSettings: () => { triggerRatio: number } } };
  readGlobalStepConfig: (env: NodeJS.ProcessEnv) => Record<string, unknown>;
  updateGlobalStepConfig: (env: NodeJS.ProcessEnv, update: (document: Record<string, unknown>) => Record<string, unknown>) => unknown;
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const revision = (value: unknown) => createHash('sha256').update(JSON.stringify(value ?? {})).digest('hex');

const toolKeys = {
  toolSearchMode: 'tool_search_mode', repeatToolCallGuard: 'repeat_call_guard',
  repeatReasoningGuard: 'repeat_reasoning_guard', repeatSingleTurnGuard: 'repeat_single_turn_guard',
};
function runtimeOptions(document: Record<string, unknown>, raw: Record<string, unknown>): RuntimeOptions {
  const tools = record(document.tools) ? document.tools : {};
  const guard = (key: Exclude<keyof typeof toolKeys, 'toolSearchMode'>, fallback: boolean) =>
    [document[key], tools[toolKeys[key]]].find((v): v is boolean => typeof v === 'boolean') ?? fallback;
  const mode = [document.toolSearchMode, document.tool_search_mode, tools.toolSearchMode, tools.tool_search_mode]
    .find((v): v is RuntimeOptions['toolSearchMode'] => searchModes.some(mode => mode === v));
  return {
    toolSearchMode: mode ?? 'off', repeatToolCallGuard: guard('repeatToolCallGuard', true),
    repeatReasoningGuard: guard('repeatReasoningGuard', false), repeatSingleTurnGuard: guard('repeatSingleTurnGuard', true),
    summaryTargetTokens: typeof raw.summaryTargetTokens === 'number' && Number.isSafeInteger(raw.summaryTargetTokens)
      && raw.summaryTargetTokens > 0 ? raw.summaryTargetTokens : 16000,
    thinkingLevel: summaryLevels.find(level => level === raw.thinkingLevel) ?? 'low',
  };
}

function setOption(document: Record<string, unknown>, input: Record<string, unknown>) {
  const { option, value } = input;
  if (Object.keys(input).length !== 3 || typeof option !== 'string' || !Object.hasOwn(input, 'value'))
    throw new Error('compaction:invalid');
  if (option === 'thinkingLevel' || option === 'summaryTargetTokens') {
    if (option === 'thinkingLevel' ? !summaryLevels.some(level => level === value)
      : typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('compaction:invalid');
    return { ...document, compaction: { ...document.compaction as object, [option]: value } };
  }
  if (!Object.hasOwn(toolKeys, option) || (option === 'toolSearchMode'
    ? !searchModes.some(mode => mode === value) : typeof value !== 'boolean')) throw new Error('compaction:invalid');
  if (document.tools !== undefined && !record(document.tools)) throw new Error('compaction:unavailable');
  const tools = { ...document.tools, [toolKeys[option as keyof typeof toolKeys]]: value };
  const next: Record<string, unknown> = { ...document, tools };
  // Higher-priority legacy aliases must not shadow an explicit change.
  delete next[option];
  if (option === 'toolSearchMode') { delete next.tool_search_mode; delete tools.toolSearchMode; }
  return next;
}

function project(document: Record<string, unknown>, defaultTriggerRatio: number): CompactionSettings {
  const raw = document.compaction ?? {};
  if (!record(raw)) throw new Error('compaction:unavailable');
  const value = defaultCompactionConfiguration(defaultTriggerRatio);
  let invalidConfiguration = false;
  if (validCompactionRatio(raw.triggerRatio)) value.triggerRatio = raw.triggerRatio;
  else if (raw.triggerRatio !== undefined) invalidConfiguration = true;
  if (typeof raw.tokenLimit === 'number' && Number.isSafeInteger(raw.tokenLimit) && raw.tokenLimit > 0) value.tokenLimit = raw.tokenLimit;
  else if (raw.tokenLimit !== undefined) invalidConfiguration = true;
  if (raw.modelTriggerRatios !== undefined) {
    if (!record(raw.modelTriggerRatios)) invalidConfiguration = true;
    else {
      const entries = Object.entries(raw.modelTriggerRatios);
      if (entries.length > 200) throw new Error('compaction:unavailable');
      value.modelTriggerRatios = Object.fromEntries(entries.filter(([key, ratio]) => {
        const valid = validCompactionModelKey(key) && validCompactionRatio(ratio);
        if (!valid) invalidConfiguration = true;
        return valid;
      })) as Record<string, number>;
    }
  }
  const options = runtimeOptions(document, raw);
  return { ...value, runtimeOptions: options, defaultTriggerRatio, revision: revision([raw, options]), policy: raw.triggerPolicy === 'legacy' ? 'legacy' : 'v2',
    enabled: raw.enabled !== false, invalidConfiguration };
}

/** Only the Desktop-owned global document is exposed; project/credential data never leaves this adapter. */
export function createCompactionConfiguration(upstream: UpstreamConfiguration, root: string, env: NodeJS.ProcessEnv) {
  // Read the bundled runtime's default without loading global or project settings.
  const defaultTriggerRatio = () => {
    const ratio = upstream.SettingsManager.inMemory().getCompactionTriggerSettings().triggerRatio;
    if (!validCompactionRatio(ratio)) throw new Error('compaction:unavailable');
    return ratio;
  };
  const checkProfile = () => {
    if (!root || !isAbsolute(root) || resolve(env.STEPCODE_STORAGE_ROOT_DIR ?? '') !== resolve(root)
      || resolve(env.STEP_CODING_AGENT_DIR ?? '') !== resolve(root, 'agent'))
      throw new Error('compaction:profile');
    // lstat can classify a Windows junction as a plain directory, so the
    // parent directory entry is checked as well before any config is read.
    const linkedEntry = (path: string) => {
      try {
        return readdirSync(dirname(path), { withFileTypes: true })
          .some(entry => entry.name === basename(path) && entry.isSymbolicLink());
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      }
    };
    for (const path of [root, join(root, 'config.toml')]) {
      try { if (lstatSync(path).isSymbolicLink() || linkedEntry(path)) throw new Error('compaction:profile'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
  };
  const read = () => {
    checkProfile();
    return project(upstream.readGlobalStepConfig(env), defaultTriggerRatio());
  };
  const save = (input: unknown) => {
    if (record(input) && Object.hasOwn(input, 'option')) {
      checkProfile();
      const fallback = defaultTriggerRatio();
      upstream.updateGlobalStepConfig(env, document => {
        if (project(document, fallback).revision !== input.revision) throw new Error('compaction:conflict');
        return setOption(document, input);
      });
      return read();
    }
    const update = validateCompactionUpdate(input);
    checkProfile();
    const fallback = defaultTriggerRatio();
    upstream.updateGlobalStepConfig(env, document => {
      const current = project(document, fallback);
      if (current.revision !== update.revision) throw new Error('compaction:conflict');
      if (current.policy === 'legacy' && !update.useRatioPolicy) throw new Error('compaction:legacy');
      const next = { ...(document.compaction as Record<string, unknown> | undefined) };
      const explicitRatio = next.triggerRatio;
      // Delete only fields owned by this editor; CLM, permissions and unknown options survive.
      delete next.triggerRatio; delete next.tokenLimit; delete next.modelTriggerRatios;
      // Keep an explicit value even when it equals this runtime's default.
      if (update.configuration.triggerRatio !== fallback || explicitRatio === fallback)
        next.triggerRatio = update.configuration.triggerRatio;
      if (update.configuration.tokenLimit !== null) next.tokenLimit = update.configuration.tokenLimit;
      if (Object.keys(update.configuration.modelTriggerRatios).length) next.modelTriggerRatios = update.configuration.modelTriggerRatios;
      if (update.useRatioPolicy) next.triggerPolicy = 'v2';
      return { ...document, compaction: next };
    });
    return read();
  };
  return { read, save };
}
