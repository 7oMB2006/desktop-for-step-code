import { useState, type ReactNode } from 'react';
import { Bot, Check, Minus } from 'lucide-react';
import './capability-settings.css';
import { DisclosureChevron } from './DisclosureChevron';
import { DisclosureSelect } from './DisclosureSelect';
import { colors, presets, selectedDraft } from './personal-role';
import type { SubagentDefinitionCatalog, SubagentDefinitionDraft } from './subagent-definitions';

function Fold({ title, count, children }: { title: string; count?: string; children: ReactNode }) {
  const [open, toggle] = useState(false);
  return <div className="personal-fold">
    <button type="button" aria-expanded={open} onClick={() => toggle(!open)}>
      <DisclosureChevron/>{title}<small className="muted">{count}</small>
    </button>
    {open && children}
  </div>;
}

export function PersonalTools({ draft, catalog, set, t }: {
  draft: ReturnType<typeof selectedDraft>; catalog: SubagentDefinitionCatalog;
  set(value: Partial<SubagentDefinitionDraft>): void; t(zh: string, en: string): string;
}) {
  const [query, search] = useState('');
  const { policy, tools } = draft;
  const servers = policy.servers;
  const n = Object.keys(servers).length;
  const labels = { none: t('无工具', 'No tools'), read: t('只读', 'Read only'),
    command: t('可执行', 'Run commands'), edit: t('可编辑', 'Edit and run commands') };
  const preset = Object.entries(presets).find(([, names]) => names.length === tools.length && names.every(name => tools.includes(name)))?.[0];
  const groups = new Map<string, string[]>();
  const matches = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase());
  const live = catalog.roleTools ?? [];
  for (const { name, server } of live) {
    if (!matches(`${server} ${name}`) || (servers[name] && servers[name] !== server)) continue;
    if (!groups.has(server)) groups.set(server, []);
    groups.get(server)!.push(name);
  }
  const offline = Object.keys(servers).filter(name => matches(name) && !live.some(tool => tool.name === name && tool.server === servers[name]));
  const builtin = presets.edit.filter(matches);
  function item(name: string, server?: string) {
    return <label key={name} className="personal-check" title={name}>
      <input type="checkbox" checked={tools.includes(name)} disabled={tools.length >= 64 && !tools.includes(name)}
        onChange={event => {
          const next = { ...servers };
          if (event.target.checked && server) next[name] = server;
          else delete next[name];
          set({ tools: event.target.checked ? [...tools, name] : tools.filter(tool => tool !== name), policy: { ...policy, servers: next } });
        }}/>
      {server && name.startsWith(`${server}__`) ? name.slice(server.length + 2) : name}
    </label>;
  }
  return <>
    <label>{t('可用工具', 'Available tools')}
      <DisclosureSelect value={preset ?? 'custom'} onChange={event => set({
        tools: presets[event.target.value as keyof typeof presets], policy: { ...policy, servers: {} },
      })}>
        {!preset && <option disabled value="custom">{t('自定义', 'Custom')}</option>}
        {Object.entries(labels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </DisclosureSelect>
    </label>
    <Fold title={t('自定义工具', 'Customize tools')} count={`${t('内置', 'Built-in')} ${tools.length - n} · MCP ${n}`}>
      <input type="search" aria-label={t('搜索工具', 'Search tools')} placeholder={t('搜索工具或服务', 'Search tools or servers')}
        value={query} onChange={event => search(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}/>
      {builtin.length > 0 && <><small className="muted">{t('内置工具', 'Built-in tools')}</small>
        <div className="personal-grid">{builtin.map(name => item(name))}</div></>}
      {offline.length > 0 && <><small className="muted">{t('当前不可用', 'Unavailable')}</small>{offline.map(name => item(name))}</>}
      {Array.from(groups, ([server, names]) => <Fold key={server} title={server} count={`${names.filter(name => tools.includes(name)).length} / ${names.length}`}>
        <div className="personal-grid">{names.map(name => item(name, server))}</div>
      </Fold>)}
      {!live.length && <small className="muted">{t('当前会话没有可用的 MCP 工具', 'No MCP tools in this conversation')}</small>}
      {!groups.size && !builtin.length && !offline.length && <small>{t('没有匹配的工具', 'No matching tools')}</small>}
    </Fold>
    <Fold title={t('高级设置', 'Advanced settings')} count={policy.project ? t('仅项目', 'Project') : t('全局', 'Global')}>
      <label>{t('适用范围', 'Scope')}
        <DisclosureSelect value={policy.project ?? ''} onChange={event => set({ policy: { ...policy, project: event.target.value || undefined } })}>
          <option value="">{t('全局', 'Global')}</option>
          {policy.project && policy.project !== catalog.project && <option value={policy.project}>{policy.project}</option>}
          <option value={catalog.project ?? 'missing'} disabled={!catalog.project}>{t('当前项目', 'Current project')} {catalog.project}</option>
        </DisclosureSelect>
      </label>
      <PersonalSwitch label={t('载入 AGENTS.md 等上下文文件', 'Load AGENTS.md and other context files')} checked={policy.inject}
        change={inject => set({ policy: { ...policy, inject } })}/>
    </Fold>
  </>;
}

export function PersonalSwitch({ label, checked, change }: { label: string; checked: boolean; change(value: boolean): void }) {
  return <label className="personal-check"><button type="button" role="switch" aria-checked={checked} aria-label={label}
    className={`cap-switch${checked ? ' on' : ''}`} onClick={() => change(!checked)}><span/></button>{label}</label>;
}

export function PersonalColor({ value, change, label }: { value?: string; change(color?: string): void; label: string }) {
  return <div className="personal-colors" role="group" aria-label={label}>
    <small className="muted"><Bot size={16} style={{ color: colors[value as keyof typeof colors] }}/>{label}</small>
    {Object.entries({ default: 'transparent', ...colors }).map(([name, color]) => {
      const selected = (value ?? 'default') === name;
      return <button key={name} type="button" aria-label={`${label} ${name}`} aria-pressed={selected} data-tooltip={name}
        style={{ backgroundColor: color }} onClick={() => change(name === 'default' ? undefined : name)}>
        {name === 'default' ? <Minus size={12}/> : selected && <Check size={13}/>}
      </button>;
    })}
  </div>;
}
