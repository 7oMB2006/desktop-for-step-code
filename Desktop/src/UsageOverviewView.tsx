import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Activity, ArrowLeft, ArrowUpRight, BarChart3, CalendarDays, Check, CircleHelp, Database, HardDrive, LineChart, RefreshCw, RotateCw } from 'lucide-react';
import { AppTooltip } from './AppTooltip';
import { ScrollThumb } from './ConversationScrollThumb';
import { IconButton } from './IconButton';
import { DailyUsage } from './UsageDaily';
import { useChartPreview } from './UsageChartPreview';
import { UsageDateRange } from './UsageDateRange';
import { usageRange, type UsageRange } from './usage-range';
import { formatUsageTotal, type UsageUnit } from './usage-unit';
import { UsageUnitButton } from './UsageUnitButton';
import { btwUsageTotals, type UsageDay, type UsageOverview } from './usage-overview';
import './text-tabs.css';
import './workbench.css';
import './usage-overview.css';

type Source = 'all' | 'official' | 'custom';
const tokens = (day: UsageDay, source: Source) => source === 'official' ? day.official : source === 'custom' ? day.custom : day.official + day.custom + day.unknown;
const chatCount = (day: UsageDay, source: Source) => source === 'official' ? day.officialChats : source === 'custom' ? day.customChats : day.chats;
export function UsageOverviewView({ embedded = false, project = false, overview, pending = false, error = false, onRefresh, onBack, controls, language = 'zh' }: {
  embedded?: boolean; project?: boolean; overview: UsageOverview; pending?: boolean; error?: boolean; onRefresh: () => void; onBack?: () => void;
  controls?: React.ReactNode; language?: string;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const locale = language === 'zh' ? 'zh-CN' : 'en-US';
  const number = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 2 });
  const compact = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(2)}M` : value >= 1e3 ? `${(value / 1e3).toFixed(1)}K` : number(value);
  const prettyDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString(locale, { month: 'long', day: 'numeric', weekday: 'short' });
  const sources: [Source, string][] = [['all', t('全部', 'All')], ['official', t('阶跃官方', 'Step official')], ['custom', t('自定义第三方', 'Custom providers')]];
  const data = overview.days;
  const offset = (new Date(`${data[0].date}T12:00:00`).getDay() + 6) % 7;
  const cells: (UsageDay | null)[] = [...Array.from({ length: offset }, () => null), ...data];
  while (cells.length % 7) cells.push(null);
  const [source, setSource] = useState<Source>('all');
  const [selected, setSelected] = useState(data.length - 1);
  const [period, setPeriod] = useState(30);
  const [customRange, setCustomRange] = useState<UsageRange>();
  const [unit, setUnit] = useState<UsageUnit>('default');
  const [chart, setChart] = useState<'bar' | 'line'>('bar');
  const chartPreview = useChartPreview(language);
  const scroll = useRef<HTMLDivElement>(null);
  const scrollId = useId();
  const heatScroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = heatScroll.current;
    if (!container) return;
    const reveal = () => {
      const selectedCell = container.querySelector<HTMLElement>('.heat-cell.is-selected');
      if (!selectedCell || container.scrollWidth <= container.clientWidth) return;
      const { left, right } = container.getBoundingClientRect();
      const cell = selectedCell.getBoundingClientRect();
      const gutter = 5; // Keep the cell's focus outline inside the scrollport.
      if (cell.left < left + gutter) container.scrollLeft += cell.left - left - gutter;
      else if (cell.right > right - gutter) container.scrollLeft += cell.right - right + gutter;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selected, error]);
  const total = data.reduce((sum, day) => sum + tokens(day, source), 0);
  const active = data.filter(day => tokens(day, source) > 0).length;
  const chats = overview.chats[source];
  const daily = data[Math.min(selected, data.length - 1)];
  const filteredTrend = customRange ? usageRange(data, customRange) : [];
  const trend = filteredTrend.length ? filteredTrend : data.slice(-period);
  const currentRange = { start: trend[0].date, end: trend.at(-1)!.date };
  const trendTotal = trend.reduce((sum, day) => sum + tokens(day, source), 0);
  const yearBtw = btwUsageTotals(data, source);
  const rangeBtw = btwUsageTotals(trend, source);
  const btwBreakdown = ({ tokens, unreported }: typeof yearBtw) => [
    tokens ? t(`含旁问 ${number(tokens)} Token`, `Includes ${number(tokens)} side-question tokens`) : '',
    unreported ? t(`${number(unreported)} 次旁问用量未知`, `Usage unknown for ${number(unreported)} side request(s)`) : '',
  ].filter(Boolean).join(' · ');
  const trendLabel = customRange ? `${currentRange.start}${t(' 至 ', ' to ')}${currentRange.end}` : t(`近${period}天`, `Last ${period} days`);
  const max = Math.max(1, ...data.map(day => tokens(day, source)));
  const trendMax = Math.max(1, ...trend.map(day => tokens(day, source)));
  const estimate = (field: 'plan' | 'api' | 'usd', prefix = '', suffix = '') => {
    const values = data.map(day => day[field]).filter((n): n is number => n !== null);
    return values.length ? `${prefix}${number(values.reduce((a, b) => a + b, 0))}${suffix}` : '—';
  };
  const points = useMemo(() => trend.map((day, i) => `${trend.length === 1 ? 494 : 34 + i / (trend.length - 1) * 920},${174 - tokens(day, source) / trendMax * 146}`).join(' '), [trend, source, trendMax]);
  const scanStatus = pending ? project ? t('正在读取统计…', 'Loading usage…') : t('正在扫描本机记录…', 'Scanning local records...')
    : overview.scannedAt ? `${t('更新于 ', 'Updated at ')}${new Date(overview.scannedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`
      : t('尚未读取', 'Not loaded');
  const sourceFilters = <div className={`workbench-segmented${embedded && !project ? ' workbench-filters' : ''}`} role="group"
    aria-label={t('统计来源', 'Usage source')}>{sources.map(([key, label]) =>
      <button type="button" key={key} aria-pressed={source === key} onClick={() => setSource(key)}>{label}</button>)}</div>;
  const report = error ? <section className="usage-error" role="alert"><Activity size={24}/>
    <h2>{project ? t('暂时无法读取项目用量', 'Unable to read project usage') : t('暂时无法读取本机记录', 'Unable to read local records')}</h2>
    {!project && <p>{t('会话文件没有改变，请重新扫描。', 'Session files are unchanged. Please scan again.')}</p>}
    <button type="button" disabled={pending} onClick={onRefresh}>{project ? t('刷新统计', 'Refresh usage') : t('重新扫描', 'Scan again')}</button>
  </section> :
      <div className={pending && (!embedded || project) ? 'usage-body is-loading' : 'usage-body'} aria-busy={pending}>
        <section className="usage-summary" aria-label={t('近一年统计', 'Past year summary')}>
          <div><span><Database size={14}/>{t('Token 总量', 'Total tokens')}</span><strong>{compact(total)}</strong><small>{t('近 365 天', 'Last 365 days')}</small>
            {(yearBtw.tokens > 0 || yearBtw.unreported > 0) && <small>{btwBreakdown(yearBtw)}</small>}</div>
          <div><span><CalendarDays size={14}/>{t('活跃天数', 'Active days')}</span><strong>{active}<small>{t('天', ' days')}</small></strong><small>{t('有用量的本地日期', 'Local dates with usage')}</small></div>
          <div><span><Activity size={14}/>{t('会话数', 'Sessions')}</span><strong>{number(chats)}</strong><small>{t('主会话', 'Main sessions')}</small></div>
          <div><span>{t('活跃日均', 'Active-day average')}</span><strong>{compact(active ? total / active : 0)}</strong><small>{t('Token / 天', 'Tokens / day')}</small></div>
        </section>
        <section className="usage-activity" aria-labelledby="activity-title">
          <div className="section-heading"><h2 id="activity-title">{t('活跃记录', 'Activity')}</h2><span>{data[0].date.replaceAll('-', '.')} — {data.at(-1)!.date.replaceAll('-', '.')}</span></div>
          <div className="heat-scroll" ref={heatScroll}>
            <div className="heat-months">{cells.filter((_, i) => i % 7 === 0).map((_, week) => {
              const day = cells.slice(week * 7, week * 7 + 7).find(d => d && Number(d.date.slice(-2)) === 1);
              return <span key={week}>{day ? new Date(`${day.date}T12:00:00`).toLocaleDateString(locale, { month: 'short' }) : ''}</span>;
            })}</div>
            <div className="heat-layout"><div className="heat-weekdays"><span>{t('一', 'M')}</span><span/><span>{t('三', 'W')}</span><span/><span>{t('五', 'F')}</span><span/><span/></div>
              <div className="heat-grid" role="group" aria-label={t('每日用量热力图', 'Daily usage heatmap')}>{cells.map((cell, index) => {
                const dayIndex = index - offset, day = data[dayIndex];
                if (!cell) return <span className="heat-placeholder" key={`empty-${index}`}/>;
                const value = tokens(day, source);
                return <button key={day.date} className={`heat-cell level-${value ? Math.min(4, Math.ceil(value / max * 4)) : 0}${dayIndex === selected ? ' is-selected' : ''}`}
                  aria-label={`${day.date}${t('，', ', ')}${number(value)} Token`} aria-pressed={dayIndex === selected} tabIndex={dayIndex === selected ? 0 : -1}
                  {...(!project && chartPreview.bind(`day-${day.date}`, { title: day.date, subtitle: prettyDate(day.date), rows: [
                    ...(source !== 'custom' ? [{ label: t('阶跃官方', 'Step official'), value: number(day.official), color: 'var(--primary)' }] : []),
                    ...(source !== 'official' ? [{ label: t('自定义第三方', 'Custom providers'), value: number(day.custom), color: '#4c9690' }] : []),
                    ...(source === 'all' && day.unknown ? [{ label: t('未识别来源', 'Unknown source'), value: number(day.unknown) }] : []),
                    { label: t('主会话数', 'Main sessions'), value: number(chatCount(day, source)) },
                    { label: t('Token 合计', 'Total tokens'), value: number(value), total: true },
                  ] }))} onClick={() => setSelected(dayIndex)}
                  onKeyDown={event => {
                    const delta = ({ ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 } as Record<string, number>)[event.key];
                    if (delta === undefined) return;
                    event.preventDefault(); const next = Math.max(0, Math.min(data.length - 1, dayIndex + delta)); setSelected(next);
                    (event.currentTarget.parentElement?.querySelectorAll('button')[next] as HTMLButtonElement)?.focus();
                  }}/>;
              })}</div>
            </div>
          </div>
          <div className="heat-footer"><span>{!total
            ? yearBtw.unreported ? t('暂无已报告的 Token 用量', 'No reported token usage yet')
              : project ? t('暂无用量记录', 'No usage records') : t('还没有本机用量记录', 'No local usage records yet')
            : project ? t(`${active} 个活跃日`, `${active} active days`) : t(`一年里，${active} 天与你一起工作`, `${active} active days together this year`)}</span>
            <div className="heat-legend"><span>{t('少', 'Less')}</span>{[0, 1, 2, 3, 4].map(level => <i key={level} className={`level-${level}`}/>)}<span>{t('多', 'More')}</span></div></div>
        </section>
        {project ? <section className="project-usage-day" data-date={daily.date} aria-label={t('选中日期用量', 'Selected day usage')} aria-live="polite">
          <header><h2>{prettyDate(daily.date)}</h2><span>{number(chatCount(daily, source))} {t('个主会话', 'main chats')}</span></header>
          <dl>
            <div><dt>{t('Token 合计', 'Total tokens')}</dt><dd>{number(tokens(daily, source))}</dd></div>
            {source !== 'custom' && <div><dt>{t('阶跃官方', 'Step official')}</dt><dd>{number(daily.official)}</dd></div>}
            {source !== 'official' && <div><dt>{t('自定义第三方', 'Custom providers')}</dt><dd>{number(daily.custom)}</dd></div>}
            {source === 'all' && daily.unknown > 0 && <div><dt>{t('未识别来源', 'Unknown source')}</dt><dd>{number(daily.unknown)}</dd></div>}
          </dl>
        </section> : <DailyUsage key={`${daily.date}:${source}`} day={daily} source={source} preview={chartPreview.bind} language={language}/>}
        <section className="usage-trends" aria-labelledby="trend-title">
          <div className="section-heading trend-heading"><h2 id="trend-title">{t('用量趋势', 'Usage trend')}</h2><div className="trend-controls">
            <UsageDateRange value={currentRange} min={data[0].date} max={data.at(-1)!.date} custom={Boolean(customRange)} onChange={setCustomRange} language={language}/>
            <div className="workbench-segmented compact" role="group" aria-label={t('趋势时间范围', 'Trend period')}>
            {[7, 30, 90].map(value => <button key={value} aria-pressed={!customRange && period === value} onClick={() => { setPeriod(value); setCustomRange(undefined); }}>{t(`近 ${value} 天`, `${value} days`)}</button>)}</div>
            <div className="chart-switch" role="group" aria-label={t('图表类型', 'Chart type')}><button className="icon-button" aria-pressed={chart === 'bar'} aria-label={t('柱状图', 'Bar chart')} data-tooltip={t('柱状图', 'Bar chart')} onClick={() => setChart('bar')}><BarChart3 size={16}/></button><button className="icon-button" aria-pressed={chart === 'line'} aria-label={t('折线图', 'Line chart')} data-tooltip={t('折线图', 'Line chart')} onClick={() => setChart('line')}><LineChart size={16}/></button></div></div>
          </div>
          <div className="trend-range-summary" role="status" aria-label={t('趋势区间合计', 'Trend range total')}>
            <div className="trend-total-controls"><span>{t('区间合计', 'Range total')}</span><strong className="trend-total-value" data-testid="trend-total">{formatUsageTotal(trendTotal, unit, language)}</strong><span>Token</span>
              <UsageUnitButton value={unit} onChange={setUnit} language={language === 'zh' ? 'zh' : 'en'}/>
            </div>
            <span>{currentRange.start}{t(' 至 ', ' to ')}{currentRange.end}<i/>{t(`共 ${trend.length} 天`, `${trend.length} days`)}</span>
          </div>
          {(rangeBtw.tokens > 0 || rangeBtw.unreported > 0) && <p className="chart-note">{btwBreakdown(rangeBtw)}</p>}
          <div className="chart-legend">{chart === 'line' ? <span><i className="official-dot"/>{sources.find(([key]) => key === source)?.[1]}{t('合计', ' total')}</span> : <>{source !== 'custom' && <span><i className="official-dot"/>{t('阶跃官方', 'Step official')}</span>}{source !== 'official' && <span><i className="custom-dot"/>{t('自定义第三方', 'Custom providers')}</span>}{source === 'all' && data.some(d => d.unknown) && <span>{t('未识别来源', 'Unknown source')}</span>}</>}<span className="chart-unit">Token</span></div>
          <div className="chart-scroll"><svg className="usage-chart" viewBox="0 0 980 205" role="img" aria-label={`${trendLabel} ${sources.find(([key]) => key === source)?.[1]} Token ${chart === 'bar' ? t('柱状图', 'bar chart') : t('折线图', 'line chart')}`}>
            {[0, 1, 2, 3].map(i => <g key={i}><line x1="34" y1={28 + i * 146 / 3} x2="966" y2={28 + i * 146 / 3} className="chart-gridline"/><text x="0" y={32 + i * 146 / 3}>{compact(trendMax * (1 - i / 3))}</text></g>)}
            {chart === 'line' ? <polyline points={points} fill="none" className="chart-line"/> : trend.map((day, i) => {
              const width = 920 / trend.length, official = source === 'custom' ? 0 : day.official / trendMax * 146;
              const custom = source === 'official' ? 0 : day.custom / trendMax * 146;
              const unknown = source === 'all' ? day.unknown / trendMax * 146 : 0;
              return <g key={day.date}>
                <rect x={34 + i * width + 2} y={174 - official} width={Math.max(2, width - 4)} height={official} rx="2" className="bar-official"/>
                <rect x={34 + i * width + 2} y={174 - official - custom} width={Math.max(2, width - 4)} height={custom} rx="2" className="bar-custom"/>
                <rect x={34 + i * width + 2} y={174 - official - custom - unknown} width={Math.max(2, width - 4)} height={unknown} rx="2" fill="var(--muted)"/></g>;
            })}
            {trend.map((day, i) => {
              const step = chart === 'bar' ? 920 / trend.length : 920 / Math.max(1, trend.length - 1);
              const x = trend.length === 1 ? 494 : chart === 'bar' ? 34 + i * step + step / 2 : 34 + i * step;
              const left = Math.max(34, x - step / 2), right = Math.min(966, x + step / 2);
              return <g key={day.date} className="trend-sample" tabIndex={i === trend.length - 1 ? 0 : -1} role="img"
                aria-label={`${day.date}${t('，', ', ')}${number(tokens(day, source))} Token`}
                {...chartPreview.bind(`trend-${day.date}`, { title: day.date, subtitle: t('每日 Token 用量', 'Daily token usage'), rows: [
                  ...(source !== 'custom' ? [{ label: t('阶跃官方', 'Step official'), value: number(day.official), color: 'var(--primary)' }] : []),
                  ...(source !== 'official' ? [{ label: t('自定义第三方', 'Custom providers'), value: number(day.custom), color: '#4c9690' }] : []),
                  ...(source === 'all' && day.unknown ? [{ label: t('未识别来源', 'Unknown source'), value: number(day.unknown) }] : []),
                  { label: t('Token 合计', 'Total tokens'), value: number(tokens(day, source)), total: true },
                ] })}
                onKeyDown={event => {
                  const delta = ({ ArrowLeft: -1, ArrowRight: 1 } as Record<string, number>)[event.key];
                  if (delta === undefined) return;
                  event.preventDefault();
                  const next = Math.max(0, Math.min(trend.length - 1, i + delta));
                  (event.currentTarget.parentElement?.querySelectorAll<SVGElement>('.trend-sample')[next])?.focus();
                }}>
                <rect className="chart-hit-area" x={left} y="28" width={right - left} height="146"/>
                <line className="trend-guide" x1={x} x2={x} y1="28" y2="174"/>
                {chart === 'line' && <circle className="trend-point" cx={x} cy={174 - tokens(day, source) / trendMax * 146} r="3"/>}
              </g>;
            })}
            {chart === 'line' && trend.length === 1 && <circle cx="494" cy={174 - tokens(trend[0], source) / trendMax * 146} r="3" fill="var(--primary)" pointerEvents="none"/>}
            {[...new Set([0, Math.floor((trend.length - 1) / 2), trend.length - 1])].map((i, j, indices) =>
              <text key={i} x={trend.length === 1 ? 494 : 34 + i / (trend.length - 1) * 920} y="199"
                textAnchor={trend.length === 1 ? 'middle' : j === 0 ? 'start' : j === indices.length - 1 ? 'end' : 'middle'}>{trend[i].date.slice(5).replace('-', '/')}</text>)}
          </svg></div>
          {chart === 'line' && <p className="chart-note">{t('折线展示当前筛选来源的 Token 合计。', 'The line shows total tokens for the selected source.')}</p>}
        </section>
        {!project && (source !== 'custom' ? <section className="usage-cost" aria-label={t('近一年阶跃官方费用估算', 'Past year Step official cost estimates')}><div><h2>{t('阶跃官方估算', 'Step official estimates')}</h2><span>{t('近 365 天 · Desktop 已记录的请求', 'Last 365 days · Requests recorded by Desktop')}</span></div>
          <div><span>Step Plan</span><strong>{estimate('plan')} <small>M Credit</small></strong></div>
          <div><span>{t('官方 API · 国内', 'Official API · China')}</span><strong>{estimate('api', '¥')}</strong></div>
          {data.some(day => day.usd !== null) && <div><span>{t('官方 API · 海外', 'Official API · Global')}</span><strong>{estimate('usd', '$')}</strong></div>}
          <button className="icon-button" aria-label={t('费用估算范围', 'Cost estimate coverage')} data-tooltip={t('M Credit 与金额分别累计，不相加。仅包含 Desktop 已记录的主会话请求，不是官方账单；历史与子代理用量可能未覆盖。', 'M Credit and currency totals are kept separate. Only main-session requests recorded by Desktop are included, not official bills; history and subagents may be missing.')}><CircleHelp size={16}/></button>
        </section> : <p className="third-party-note"><CircleHelp size={14}/>{t('第三方仅统计 Token，不提供费用估算。', 'Custom providers track tokens only, without cost estimates.')}</p>)}
        {!project && <footer className="usage-footnote"><span><Check size={13}/>{t('社区版仅保存在本机，暂不支持随账户云端保存或跨设备同步。', 'Community edition data stays on this device; account cloud storage and cross-device sync are not supported.')}</span><span>{t('不含其他设备记录与官网账单', 'Excludes other devices and official bills')}</span></footer>}
        {overview.limited.length > 0 && <p className="coverage-note" role="status">{t('部分历史记录缺少统计元数据，当前结果覆盖不完整。无法识别来源的用量仅计入「全部」，不归入官方或第三方。', 'Some historical records lack usage metadata, so coverage is incomplete. Unknown sources count toward All only, not official or custom providers.')}</p>}
        {overview.btwLimited && <p className="coverage-note" role="status">{t('部分旁问用量未能保存或读取。', 'Some side-question usage records could not be saved or read.')}</p>}
        <p className="chart-note">{project
          ? t('只统计所选项目。Token 含已记录的子代理、分支与上下文压缩用量；按电脑日期统计。', 'Only the selected project is counted, using Desktop dates. Tokens include recorded subagents, branches and context compaction.')
          : t('主会话去重计数；Token 包含已记录的子代理、分支、上下文压缩和旁问用量。按本机日期统计。', 'Main sessions are deduplicated. Tokens include recorded subagents, branches, context compaction and side questions. Grouped by local date.')}</p>
        {!project && source !== 'custom' && <p className="chart-note">{t('费用仅累计 Desktop 已保存的估算记录，不含旁问；沿用请求发生时的计费模式与规则，未记录的历史显示「—」。', 'Costs sum saved Desktop estimates, excluding side questions. Estimates use the billing mode and rules at request time; unrecorded history shows a dash.')}
          {overview.estimates && t(` 已记录 ${overview.estimates.recorded} 次请求${overview.estimates.unknown ? `，其中 ${overview.estimates.unknown} 次无法估算` : ''}。`, ` ${number(overview.estimates.recorded)} recorded requests${overview.estimates.unknown ? `; ${number(overview.estimates.unknown)} could not be estimated` : ''}.`)}
          {overview.estimates?.limited && t('部分估算文件未能读取。', ' Some estimate files could not be read.')}</p>}
      </div>;

  if (project) return <div className="usage-preview-surface is-embedded is-project"><div className="usage-page">
    <div className="usage-toolbar">{sourceFilters}<div className="scan-state" role="status">{scanStatus}</div></div>
    {report}
    {chartPreview.preview}
  </div></div>;

  if (embedded) return <div className="usage-preview-surface is-embedded workbench-surface">
    <header className="workbench-heading workbench-column" data-list="true">
      <div className="workbench-title">
        {onBack && <IconButton title={t('返回会话', 'Back to conversation')} onClick={onBack}><ArrowLeft size={17}/></IconButton>}
        <BarChart3 size={20} aria-hidden="true"/>
        <h1>{t('用量', 'Usage')}</h1>
        <span className="workbench-count">{t('仅本机', 'Local only')}</span>
      </div>
      {sourceFilters}
      <div className="workbench-actions">
        <span className="scan-state" role="status">{pending ? t('刷新中…', 'Refreshing...') : scanStatus}</span>
        <IconButton title={t('刷新统计', 'Refresh usage')} disabled={pending} onClick={onRefresh}><RotateCw size={15}/></IconButton>
        {controls}
      </div>
    </header>
    <div className="workbench-scroll-frame">
      <div className="workbench-scroll usage-scroll" ref={scroll} id={scrollId}>
        <main className="usage-page workbench-column">{report}</main>
      </div>
      <ScrollThumb scrollRef={scroll} scrollId={scrollId} language={language === 'zh' ? 'zh' : 'en'}
        label={t('用量页面滚动', 'Usage page scroll')} className="workbench-scroll-thumb" contentSelector=".usage-page" messageCount={data.length}/>
    </div>
    {chartPreview.preview}
  </div>;

  return <div className="usage-preview-surface"><main className="usage-page">
    <header className="usage-header">
      <div className="usage-title"><img src={new URL('../public/StepCode.svg', import.meta.url).href} alt="" width="27" height="27"/><h1>{t('用量', 'Usage')}</h1><span className="usage-badge"><HardDrive size={12}/>{t('仅本机', 'Local only')}</span></div>
      {controls && <div className="preview-actions">{controls}</div>}
    </header>
    <nav className="usage-tabs" aria-label={t('用量页面', 'Usage pages')}><span aria-current="page">{t('统计总览', 'Overview')}</span><a className="text-tab" href="./usage-account.html?state=token">{t('套餐与余额', 'Plan and balance')}<ArrowUpRight size={12}/></a></nav>
    <div className="usage-toolbar">
      {sourceFilters}
      <div className="scan-state" role="status"><span>{scanStatus}</span><button className="icon-button" aria-label={t('刷新统计', 'Refresh usage')} data-tooltip={t('刷新本机统计', 'Refresh local usage')} disabled={pending} onClick={onRefresh}><RefreshCw size={14}/></button></div>
    </div>
    {report}
    <AppTooltip/>
    {chartPreview.preview}
  </main></div>;
}
