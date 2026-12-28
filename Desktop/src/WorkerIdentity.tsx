import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Bot, Check, ImagePlus, Save, X } from 'lucide-react';
import codex from './assets/providers/codex-color.svg';
import claudeCode from './assets/providers/claude-code.png';
import hermes from './assets/providers/hermesagent.svg';
import openclaw from './assets/providers/openclaw-color.svg';
// stablyai/orca v1.4.299, resources/build/icon.png (public/orca-icon-LICENSE.txt).
import orca from './assets/providers/orca.png';
import { DisclosureSelect } from './DisclosureSelect';
import type { RuntimeSummary } from './contracts';
import { workerColors, type WorkerAppearance, type WorkerManagementState, type WorkerPreset } from './worker-management';

const marks = { Codex: codex, 'Claude Code': claudeCode, Hermes: hermes, OpenClaw: openclaw, Orca: orca };
export function sidebarCallerMarks(runtimes: readonly RuntimeSummary[]) {
  const marks = new Map<string, { name: string; live: boolean; mark: React.ReactNode }>();
  for (const { sessionId, sidebarSender: sender } of runtimes) {
    if (sender && !marks.has(sessionId)) marks.set(sessionId, {
      name: sender.name, live: sender.live, mark: <WorkerMark preset={sender.preset} avatar={sender.avatar}/>,
    });
  }
  return marks.size ? marks : undefined;
}
export function WorkerSignature({ name, preset, avatar }: { name: string; preset?: WorkerPreset; avatar?: string }) {
  return <span className="worker-divider-caller"><WorkerMark preset={preset} avatar={avatar}/><bdi>{name}</bdi></span>;
}
export function WorkerMark({ preset = 'custom', avatar }: { preset?: WorkerPreset; avatar?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!avatar || !ref.current) return;
    const pixels = Uint8ClampedArray.from(atob(avatar), c => c.charCodeAt(0));
    ref.current.getContext('2d')?.putImageData(new ImageData(pixels, 32, 32), 0, 0);
  }, [avatar]);
  if (avatar) return <canvas ref={ref} className="worker-mark" aria-hidden width={32} height={32}/>;
  if (preset === 'custom') return <Bot size={16} aria-hidden/>;
  return <img className="worker-mark" data-preset={preset} src={marks[preset]} alt=""/>;
}

async function pixels(file: File) {
  if (file.size > 4 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw Error();
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > 16000000) throw Error();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d')!;
    const d = Math.min(bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, (bitmap.width - d) / 2, (bitmap.height - d) / 2, d, d, 0, 0, 32, 32);
    return btoa(String.fromCharCode(...ctx.getImageData(0, 0, 32, 32).data));
  } finally { bitmap.close(); }
}

export function WorkerAppearanceEditor({ client, zh, locked, save }: {
  client: WorkerManagementState['clients'][number]; zh: boolean; locked: boolean; save(a: WorkerAppearance): void;
}) {
  const [draft, set] = useState<WorkerAppearance>(client.appearance ?? { name: client.name, color: workerColors[0], border: 'solid' });
  const [error, fail] = useState(false);
  const [loading, load] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const upload = zh ? '选择本地头像' : 'Choose local avatar', remove = zh ? '移除头像' : 'Remove avatar';
  return <fieldset disabled={locked || loading} className="worker-appearance">
    <div className="worker-fields">
      <label>{zh ? '显示名称' : 'Display name'}<input maxLength={64} value={draft.name}
        onChange={e => set({ ...draft, name: e.target.value })}/></label>
      <label>{zh ? '消息边框' : 'Message border'}<DisclosureSelect value={draft.border}
        onChange={e => set({ ...draft, border: e.target.value as WorkerAppearance['border'] })}>
        <option value="solid">{zh ? '实线' : 'Solid'}</option><option value="dashed">{zh ? '虚线' : 'Dashed'}</option>
        <option value="stripe">{zh ? '侧边强调' : 'Side stripe'}</option>
      </DisclosureSelect></label>
    </div>
    <div className="accent-swatches">
      {workerColors.map((color, i) => {
        const name = (zh ? ['蓝色', '青色', '紫色', '橙色', '玫红'] : ['Blue', 'Teal', 'Purple', 'Orange', 'Rose'])[i];
        return <button key={color} className="accent-swatch" type="button" aria-pressed={draft.color === color}
          style={{ '--swatch': color, '--swatch-ink': 'white' } as CSSProperties} aria-label={name} data-tooltip={name}
          onClick={() => set({ ...draft, color })}><Check size={14}/></button>;
      })}
      <WorkerMark preset={client.preset} avatar={draft.avatar}/>
      <input hidden type="file" ref={file} accept="image/png,image/jpeg,image/webp" onChange={async e => {
        const selected = e.target.files?.[0];
        e.target.value = '';
        if (!selected) return;
        load(true); fail(false);
        try { const avatar = await pixels(selected); set(prev => ({ ...prev, avatar })); }
        catch { fail(true); } finally { load(false); }
      }}/>
      <button type="button" className="icon-button" data-tooltip={upload} aria-label={upload} onClick={() => file.current?.click()}><ImagePlus size={16}/></button>
      {draft.avatar && <button type="button" className="icon-button" data-tooltip={remove} aria-label={remove}
        onClick={() => { const next = { ...draft }; delete next.avatar; set(next); }}><X size={16}/></button>}
    </div>
    {error && <p role="alert">{zh ? '请使用 4 MB、1600 万像素以内的 PNG、JPEG 或 WebP。' : 'Use PNG, JPEG or WebP up to 4 MB and 16 MP.'}</p>}
    <button type="button" disabled={!draft.name.trim()} onClick={() => save({ ...draft, name: draft.name.trim() })}>
      <Save size={14}/>{zh ? '保存外观' : 'Save appearance'}</button>
  </fieldset>;
}
