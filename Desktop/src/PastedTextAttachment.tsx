import { useContext } from 'react';
import { FileText } from 'lucide-react';
import { FileOpeningContext } from './FileOpening';
import type { ComposerOwner } from './window-conversation';

export const pastedTextName = (language: 'zh' | 'en') => language === 'zh' ? '\u7c98\u8d34\u6587\u672c.txt' : 'Pasted text.txt';

export function PastedTextAttachment({ id, owner, language, size }: {
  id: string; owner?: ComposerOwner; language: 'zh' | 'en'; size?: number;
}) {
  const { openFile, onError } = useContext(FileOpeningContext);
  const label = language === 'zh' ? '\u9884\u89c8\u7c98\u8d34\u6587\u672c' : 'Preview pasted text';
  const name = pastedTextName(language);
  const inComposer = size !== undefined;
  const contents = <><FileText size={inComposer ? 27 : 14} aria-hidden="true"/><span>{name}</span>
    {inComposer && <small>{(size / 1024).toFixed(1)} KB</small>}</>;
  if (!owner) return <span className="sent-attachment">{contents}</span>;
  return <button type="button" className={inComposer ? 'attachment-open attachment-file' : 'sent-attachment sent-paste'}
    aria-label={label} data-tooltip={label} onClick={() => {
      void openFile({ pastedTextId: id, owner }, 'preview').catch(error => onError(error instanceof Error ? error.message : String(error)));
    }}>{contents}</button>;
}
