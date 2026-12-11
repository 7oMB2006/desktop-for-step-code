import { Fragment, useState, type ReactNode } from 'react';
import { FileText, ImageOff } from 'lucide-react';
import type { DocxBlock, DocxContent, DocxInline, FilePreviewData } from './contracts';

type Translate = (zh: string, en: string) => string;

function PreviewDocumentImage({ src, alt, t }: { src?: string; alt: string; t: Translate }) {
  const [failed, setFailed] = useState(false);
  return src && !failed
    ? <img className="file-preview-docx-image" src={src} alt={alt || t('文档插图', 'Document image')}
        loading="lazy" decoding="async" onError={() => setFailed(true)}/>
    : <span className="file-preview-docx-image-missing"><ImageOff size={14} aria-hidden="true"/>
        {alt ? `${alt} · ` : ''}{t('图片不可预览', 'Image unavailable')}</span>;
}

function renderInline(item: DocxInline, images: DocxContent['images'], t: Translate): ReactNode {
  if (item.kind === 'image') {
    const src = item.resource ? images[item.resource] : undefined;
    return <PreviewDocumentImage key={src} src={src} alt={item.alt} t={t}/>;
  }
  let text: ReactNode = item.text;
  if (item.bold) text = <strong>{text}</strong>;
  if (item.italic) text = <em>{text}</em>;
  if (item.underline) text = <u>{text}</u>;
  return text;
}

const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
function renderBlocks(blocks: DocxBlock[], images: DocxContent['images'], t: Translate): ReactNode {
  return blocks.map((block, index) => {
    if (block.kind === 'paragraph') {
      const Tag = headings[(block.heading ?? 0) - 1] ?? 'p';
      return <Tag key={index}>{block.content.length ? block.content.map((item, inlineIndex) =>
        <Fragment key={inlineIndex}>{renderInline(item, images, t)}</Fragment>) : <br/>}</Tag>;
    }
    return <div className="file-preview-docx-table" key={index} tabIndex={0} role="region" aria-label={t('文档表格', 'Document table')}>
      <table><tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.cells.map((cell, cellIndex) =>
        <td key={cellIndex} colSpan={cell.span}>{renderBlocks(cell.blocks, images, t)}</td>)}</tr>)}</tbody></table>
    </div>;
  });
}

export function DocxPreview({ file, t }: { file: Extract<FilePreviewData, { mode: 'docx' }>; t: Translate }) {
  if (file.document?.blocks.length) {
    return <article className="file-preview-docx">{renderBlocks(file.document.blocks, file.document.images, t)}</article>;
  }
  return <div className="file-preview-document-state" role="status"><FileText size={23} aria-hidden="true"/>
    {file.reason === 'size' ? t('DOCX 超出预览大小限制，请使用外部应用打开。', 'This DOCX exceeds the preview size limit. Open it in an external app.')
      : file.reason === 'document' ? t('无法预览此 DOCX，请使用外部应用打开。', 'This DOCX could not be previewed. Open it in an external app.')
      : t('没有可预览的正文。', 'No document body to preview.')}
  </div>;
}
