import { useLayoutEffect, useRef, useState } from 'react';
import { FolderOpen, Plus } from 'lucide-react';
import { DisclosureSelect } from './DisclosureSelect';
import { HookProjectPicker, useHookMutation, type HookLanguage } from './HookControls';
import type { HookRuntimeBridge, HookRuntimeResourceDraft, HookRuntimeSettings } from './hook-runtime-contract';
import { HookTextList, matchesHookId, runtimeActionLabel, type HookTextRow } from './RuntimeHookControls';

type ResourceBridge = Pick<HookRuntimeBridge, 'hookRuntimeAddResource' | 'hookRuntimeRemoveResource'>;

function parseEndpoint(value: string) {
  try {
    const url = new URL(value);
    const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (url.username || url.password || url.search || url.hash) return;
    if (url.protocol === 'https:' && (!url.port || loopback) || url.protocol === 'http:' && loopback) return url.href;
  } catch { /* Let the field keep its draft. */ }
}

export function HookResourceSettings({ bridge, value, language, onChange }: {
  bridge: ResourceBridge; value: HookRuntimeSettings; language: HookLanguage; onChange(settings: HookRuntimeSettings): void;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const [kind, setKind] = useState<HookRuntimeResourceDraft['kind']>();
  const [projectRef, setProjectRef] = useState('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [fields, setFields] = useState<HookTextRow[]>([]);
  const [args, setArgs] = useState<HookTextRow[]>([]);
  const [resourceError, setResourceError] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const editing = Boolean(kind);
  useLayoutEffect(() => { if (editing) form.current?.querySelector('select')?.focus(); }, [editing]);
  const action = useHookMutation(language);
  const dismiss = () => {
    action.clearError();
    setKind(undefined);
    setProjectRef('');
    setName('');
    setUrl('');
    setFields([]);
    setArgs([]);
    setResourceError('');
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  };
  const names = fields.map(field => field.value.trim());
  const trusted = value.projects.some(project => project.ref === projectRef && project.trusted);
  const endpoint = parseEndpoint(url);
  const disabled = !value.supported || action.pending || !trusted || !name.trim();
  const submit = () => {
    if (!kind || disabled) return;
    let request: HookRuntimeResourceDraft;
    if (kind === 'http.postProfile') {
      if (!endpoint) {
        setResourceError(t('请使用不含凭据、查询参数或片段的 HTTPS 地址。本机回环地址也可使用 HTTP。',
          'Use an HTTPS URL without credentials, query or fragment. A local loopback endpoint may also use HTTP.'));
        return;
      }
      if (!names.every(matchesHookId) || new Set(names).size !== names.length) {
        setResourceError(t('每个字段名都需要是不同的小写 ID。', 'Use a unique lowercase ID for each field.'));
        return;
      }
      request = { kind, name: name.trim(), projectRef, url: endpoint, fields: names };
    } else request = { kind, name: name.trim(), projectRef, args: args.map(arg => arg.value) };
    setResourceError('');
    void action.perform(async () => {
      const settings = await bridge.hookRuntimeAddResource(request);
      dismiss();
      onChange(settings);
    });
  };
  return <section>
    <div className="hooks-section-heading">
      <h3 data-settings-anchor="hook-action-resources">{t('动作资源', 'Action resources')}</h3>
      <button ref={trigger} type="button" data-testid="hooks-resource-new"
        disabled={editing || action.pending || !value.supported || !value.projects.some(project => project.trusted)}
        onClick={() => { action.clearError(); setKind('command.runRecipe'); }}><Plus size={15}/>{t('添加资源', 'Add resource')}</button>
    </div>
    {!kind && !value.resources.length && <p>{t('尚未保存命令配方或 HTTP 目的地。', 'No command recipes or HTTP endpoints saved.')}</p>}
    {kind && <form ref={form} className="hooks-runtime-form" aria-label={t('添加 Hook 资源', 'Add Hook resource')} onSubmit={event => { event.preventDefault(); submit(); }}>
      <div className="hooks-runtime-grid">
        <HookProjectPicker projects={value.projects} value={projectRef} language={language} testId="hooks-resource-project"
          onChange={setProjectRef} disabled={action.pending}/>
        <label>{t('资源类型', 'Resource type')}
          <DisclosureSelect value={kind} disabled={action.pending} data-testid="hooks-resource-kind" onChange={event => {
            setResourceError('');
            action.clearError();
            setKind(event.target.value as HookRuntimeResourceDraft['kind']);
          }}>
            <option value="command.runRecipe">{t('命令配方', 'Command recipe')}</option>
            <option value="http.postProfile">{t('HTTP 目的地', 'HTTP endpoint')}</option>
          </DisclosureSelect>
        </label>
        <label>{t('显示名称', 'Display name')}
          <input value={name} maxLength={80} required data-testid="hooks-resource-name" disabled={action.pending}
            onChange={event => setName(event.target.value)}/>
        </label>
        {kind === 'http.postProfile' && <label>{t('POST 地址', 'POST URL')}
          <input type="url" value={url} maxLength={1024} required data-testid="hooks-resource-url" disabled={action.pending}
            onChange={event => { setResourceError(''); setUrl(event.target.value); }}/>
        </label>}
      </div>
      {kind === 'command.runRecipe' ? <>
        <p>{t('可执行文件以你的本机权限在选定项目中运行。插件不能修改程序或参数。',
          'The executable runs in the selected project with your local permissions. Plugins cannot change the program or its arguments.')}</p>
        <HookTextList title={t('固定参数', 'Fixed arguments')} label={t('参数', 'Argument')}
          addLabel={t('添加参数', 'Add argument')} removeLabel={t('移除参数', 'Remove argument')} values={args}
          onChange={setArgs} max={24} maxLength={1024} disabled={action.pending}/>
      </> : <HookTextList title={t('允许发送的字段', 'Fields allowed in requests')} label={t('字段', 'Field')}
        addLabel={t('添加字段', 'Add field')} removeLabel={t('移除字段', 'Remove field')} values={fields}
        onChange={setFields} max={12} maxLength={64} disabled={action.pending}/>}
      <div className="hooks-actions">
        <button type="submit" className="primary" data-testid="hooks-resource-save" disabled={disabled}>
          {kind === 'command.runRecipe'
            ? <><FolderOpen size={15}/>{t('选择可执行文件', 'Choose executable')}</>
            : t('审核 HTTP 目的地', 'Review HTTP endpoint')}
        </button>
        <button type="button" disabled={action.pending} onClick={dismiss}>{t('取消', 'Cancel')}</button>
      </div>
    </form>}
    {(action.error || resourceError) && <p className="hooks-error" role="alert">{action.error || resourceError}</p>}
    {!!value.resources.length && <ul className="hooks-rows" aria-label={t('动作资源', 'Action resources')}>
      {value.resources.map(resource => <li className="hooks-rule-row" key={resource.id}>
        <div>
          <strong>{resource.name}</strong>
          <small>{value.projects.find(project => project.ref === resource.projectRef)?.label ?? t('项目已不可用', 'Project unavailable')}
            {' · '}{runtimeActionLabel(resource.kind, language)}</small>
          <small className="hooks-exact">{resource.detail}{resource.args && <> <code>{JSON.stringify(resource.args)}</code></>}</small>
          {!!resource.fields?.length && <small>{t('允许字段：', 'Allowed fields: ')}<code>{resource.fields.join(', ')}</code></small>}
        </div>
        <button type="button" data-testid="hooks-resource-remove" aria-label={t(`移除资源 ${resource.name}`, `Remove resource ${resource.name}`)}
          disabled={action.pending || editing} onClick={() => void action.perform(async () => {
            onChange(await bridge.hookRuntimeRemoveResource(resource.id, resource.revision));
            requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
          })}>{t('移除资源', 'Remove resource')}</button>
      </li>)}
    </ul>}
  </section>;
}
