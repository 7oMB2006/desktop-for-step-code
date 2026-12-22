import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { FileOpeningContext } from './FileOpening';
import { FilePreviewPanel } from './FilePreviewPanel';
import { MAX_FILE_PREVIEW_TABS, type FilePreviewTab } from './file-preview-interaction';
import type { FilePreviewData } from './contracts';

type Props = Pick<ComponentProps<typeof FilePreviewPanel>, 'owner' | 'open' | 'replaced' | 'expanded' | 'overlay' |
  'language' | 'width' | 'onWidthChange' | 'onClose' | 'onToggleExpanded' | 'onError'> & {
  preview(path: string): Promise<FilePreviewData | undefined>;
};

// Mounted per takeover. Retain tab identities, not the bytes of background documents.
export function TakeoverFiles({ preview, ...props }: Props) {
  const [tabs, setTabs] = useState<FilePreviewTab[]>([]);
  const [file, setFile] = useState<FilePreviewData>();
  const [error, setError] = useState(false);
  const [failedTab, setFailedTab] = useState<string>();
  const serial = useRef(0);
  const currentTabs = useRef(tabs);
  currentTabs.current = tabs;
  const unavailable = props.language === 'zh' ? '只能预览当前工作树内支持的文件' : 'Choose a supported file in this worktree';
  const load = async (path: string) => {
    const request = ++serial.current;
    setError(false);
    try {
      const next = await preview(path);
      if (!next || serial.current !== request) return;
      setFile(next);
      setFailedTab(undefined);
      setTabs(old => old.some(tab => tab.key === next.id) ? old : [...old, {
        key: next.id, name: next.name, path: next.path, target: { grantId: next.id },
      }].slice(-MAX_FILE_PREVIEW_TABS));
    } catch {
      if (serial.current !== request) return;
      if (path && currentTabs.current.some(tab => tab.key === path)) {
        setFailedTab(path); setFile(undefined);
      } else setError(true);
    }
  };
  useEffect(() => {
    if (!props.open) return;
    let live = true;
    const off = window.desktop?.onWorkerDrop?.(props.owner, async paths => {
      for (const path of paths) if (live) await load(path);
    });
    return () => { live = false; serial.current++; off?.(); };
  }, [props.open, props.owner, preview]);
  return <FileOpeningContext.Provider value={{
    privateOwner: props.owner, onError: props.onError,
    openFile: target => load(target && 'grantId' in target ? target.grantId : ''),
    openWeb: async () => { throw new Error(unavailable); },
  }}>
    <FilePreviewPanel {...props} file={file} active={failedTab ?? file?.id} tabs={tabs} loadError={failedTab ? unavailable : undefined}
      dropIssues={error ? [{ reason: 'unreadable', name: unavailable }] : undefined}
      onSelectTab={tab => load(tab.key)} clearDropIssues={() => setError(false)}
      onCloseTab={key => {
        const remaining = tabs.filter(tab => tab.key !== key);
        setTabs(remaining);
        serial.current++;
        if ((failedTab ?? file?.id) !== key) return;
        setFailedTab(undefined);
        setFile(undefined);
        if (remaining.length) void load(remaining.at(-1)!.key);
      }}/>
  </FileOpeningContext.Provider>;
}
