import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, FileText, X } from 'lucide-react';
import { AttentionHighlight } from './AttentionHighlight';
import type { SkillMigrationBridge, SkillMigrationPreview, SkillMigrationResult, SkillMigrationScan, SkillMigrationSelection } from './skill-migration';

export interface SkillReviewSelection { count: number; ready: SkillMigrationSelection[] | null }

export function SkillMigrationSettings({ bridge, language, scan, results, locked, onSelection }: {
  bridge: SkillMigrationBridge; language: string; scan: SkillMigrationScan;
  results: SkillMigrationResult[]; locked: boolean; onSelection(value: SkillReviewSelection): void;
}) {
  const t = (cn: string, en: string) => language === 'zh' ? cn : en;
  const [names, setNames] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reviews, setReviews] = useState<Record<string, SkillMigrationPreview>>({});
  const [current, setCurrent] = useState<string>();
  const [file, setFile] = useState<{ path: string; text: string | null }>();
  const [reviewing, setReviewing] = useState(false);
  const pending = locked || reviewing;
  const [error, setError] = useState('');
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const act = async (action: () => Promise<void>) => {
    setReviewing(true); setError('');
    try { await action(); }
    catch { setError(t('无法预览 Skill。请检查源文件后重新扫描。', 'Could not preview the skill. Check the source files and scan again.')); }
    finally { setReviewing(false); }
  };
  const review = async (id: string) => {
    const value = reviews[id] ?? await bridge.skillMigrationPreview(id);
    setReviews(old => ({ ...old, [id]: value }));
    setCurrent(id); setFile(undefined);
    requestAnimationFrame(() => reviewHeading.current?.focus());
  };
  const candidate = scan.candidates.find(item => item.id === current);
  const completed = useMemo(() => new Set(results.filter(item => item.status === 'imported').map(item => item.id)), [results]);
  const checked = useMemo(() => scan.candidates.filter(item => selected.has(item.id) && !completed.has(item.id)), [scan, selected, completed]);
  const validName = (value: string) => value.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value);
  const nameOf = (id: string, name: string) => names[id] ?? name;
  const reviewSelection = useMemo((): SkillReviewSelection => {
    const items = checked.map(item => ({ id: item.id, name: names[item.id] ?? item.name, fingerprint: reviews[item.id]?.fingerprint ?? '' }));
    const ready = !reviewing && items.every((item, i) => item.fingerprint && validName(item.name)
      && (!checked[i].conflict || item.name !== checked[i].name))
      && new Set(items.map(item => item.name)).size === items.length;
    return { count: items.length, ready: ready ? items : null };
  }, [checked, names, reviews, reviewing]);
  useEffect(() => onSelection(reviewSelection), [onSelection, reviewSelection]);
  const preview = current ? reviews[current] : undefined;
  const ready = scan.candidates.filter(item => !item.conflict && !completed.has(item.id));
  const nextReview = checked.find(item => !reviews[item.id]);
  return <>
    <p className="muted" role="status">{t(`发现 ${scan.candidates.length} 个 Skill`, `${scan.candidates.length} skills found`)}{scan.skipped > 0 && t(` · 跳过 ${scan.skipped} 项`, ` · ${scan.skipped} items skipped`)}</p>
    {!!scan.unreadableRoots && <p className="import-error" role="status">{t('部分 Skills 目录无法读取。', 'Some skill directories could not be read.')}</p>}
    {error && <p className="import-error" role="alert">{error}</p>}
    {scan.candidates.length > 0 && <>
      <div className="import-bulk">
        <button type="button" className="migration-quiet-action" disabled={pending || !ready.length || ready.length > 50}
          onClick={() => setSelected(new Set(ready.map(item => item.id)))}>{t('选择无冲突项', 'Select non-conflicting skills')}</button>
        <span className="muted" role="status">{t(`已选 ${checked.length} / 50 · 已预览 ${checked.filter(item => reviews[item.id]).length}`, `${checked.length} / 50 selected · ${checked.filter(item => reviews[item.id]).length} reviewed`)}</span>
        {checked.length > 0 && <button type="button" className="icon-button import-clear" disabled={pending}
          aria-label={t('清空选择', 'Clear selection')} data-tooltip={t('清空选择', 'Clear selection')} onClick={() => setSelected(new Set())}><X size={14}/></button>}
        {nextReview && <AttentionHighlight>
          <button type="button" disabled={pending} onClick={() => void act(() => review(nextReview.id))}>
            <Eye size={15}/><span>{t('预览下一项', 'Review next')}</span>
          </button>
        </AttentionHighlight>}
      </div>
      <div className="import-candidates" aria-label={t('发现的 Skills', 'Discovered skills')}>
        {scan.candidates.map(item => <div className={`import-candidate${selected.has(item.id) ? ' is-selected' : ''}`} key={item.id}>
          <input type="checkbox" aria-label={`${t('选择', 'Select')} ${item.name} (${item.location})`}
            disabled={pending || completed.has(item.id) || !selected.has(item.id) && checked.length >= 50}
            checked={selected.has(item.id) && !completed.has(item.id)} onChange={event => {
              const check = event.target.checked;
              setSelected(old => { const next = new Set(old); if (check) next.add(item.id); else next.delete(item.id); return next; });
            }}/>
          <div className="skill-migration-label"><strong>{item.name}</strong><small>{item.location}</small>
            {(item.conflict || completed.has(item.id)) && <small>{completed.has(item.id) ? t('已导入 · 停用', 'Imported · Off') : t('同名 · 改名或跳过', 'Name conflict · Rename or skip')}</small>}</div>
          <button type="button" className="icon-button import-candidate-preview" disabled={pending} aria-label={`${t('预览', 'Preview')} ${item.name} (${item.location})`}
            data-reviewed={reviews[item.id] ? true : undefined} data-tooltip={reviews[item.id] ? t('已预览', 'Reviewed') : t('预览', 'Preview')}
            onClick={() => void act(() => review(item.id))}><Eye size={15}/></button>
        </div>)}
      </div>
    </>}
    {preview && candidate && <section className="import-preview" aria-label={t('Skill 预览', 'Skill preview')}>
      <h4 ref={reviewHeading} tabIndex={-1}>{candidate.name}</h4>
      <p className="muted">{candidate.description}</p>
      <label>{t('导入名称', 'Import name')}<input value={nameOf(candidate.id, candidate.name)} maxLength={64} spellCheck={false}
        disabled={pending || completed.has(candidate.id)} aria-invalid={!validName(nameOf(candidate.id, candidate.name)) || undefined}
        onChange={event => setNames(old => ({ ...old, [candidate.id]: event.target.value }))}/></label>
      {candidate.conflict && nameOf(candidate.id, candidate.name) === candidate.name
        && <p className="import-error">{t('请改用新名称，或取消勾选此项。', 'Choose a different name or deselect this skill.')}</p>}
      <div className="skill-migration-files" aria-label={t('预览文件', 'Preview files')}>
        <button type="button" aria-pressed={!file} onClick={() => setFile(undefined)} disabled={pending}><FileText size={14}/>SKILL.md</button>
        {preview.files.map(item => <button type="button" key={item.path} aria-pressed={file?.path === item.path} disabled={pending}
          onClick={() => void act(async () => setFile({ path: item.path, text: await bridge.skillMigrationFile(candidate.id, preview.fingerprint, item.path) }))}>
          <FileText size={14}/><span>{item.path}</span><small>{item.size} B</small></button>)}
      </div>
      {preview.omitted > 0 && <p className="muted">{t(`${preview.omitted} 项不在导入范围内。`, `${preview.omitted} items are outside the import scope.`)}</p>}
      <pre tabIndex={0} aria-label={file?.path ?? 'SKILL.md'}>{file ? file.text ?? t('此文件不能以文本预览。', 'This file has no text preview.') : preview.document}</pre>
    </section>}
    {results.length > 0 && <section className="import-jobs" aria-label={t('导入结果', 'Import results')}>
      <h4>{t('导入结果', 'Import results')}</h4>
      <ul>{results.map(item => <li key={item.id}>{item.name}: {item.status === 'imported' ? t('已导入，停用', 'Imported, off') : item.status === 'conflict' ? t('已跳过，同名', 'Skipped, name conflict') : item.status === 'changed' ? t('源文件已变动，请重新扫描', 'Source changed; scan again') : t('导入失败', 'Import failed')}</li>)}</ul>
    </section>}
  </>;
}
