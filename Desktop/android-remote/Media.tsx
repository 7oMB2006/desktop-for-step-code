import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { Download, ImageOff, LoaderCircle, Maximize2, Minimize2, X } from 'lucide-react';
import { PreviewImage, useNearViewport, type OpenConversationImage } from '../src/ConversationMedia';
import { ArtifactStrip } from '../src/TurnArtifacts';
import { WEB_REMOTE_IMAGE_BYTES, WEB_REMOTE_IMAGES, type WebRemoteImage, type WebRemoteOutput } from '../src/web-remote';
import { WebMessage, type WebMessageMedia } from '../web-remote/Message';
import { translate, type Language, type RemoteTransport } from './transport';

type Target = { transport: RemoteTransport; sessionId: string; language: Language };
type InlineProps = Target & { image: WebRemoteImage; alt?: string; openImage: OpenConversationImage };
export type ImageVisit = { src: string; name: string; anchor: HTMLElement };

let activeReads = 0;
const imageQueue: Array<() => void> = [];
function drainImages() {
  while (activeReads < 2 && imageQueue.length) imageQueue.shift()!();
}

function InlineImage({ image, alt, openImage, transport, sessionId, language }: InlineProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const near = useNearViewport(anchor);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<string | null>();
  const t = translate(language);
  const name = alt || image.name;
  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    const job = () => {
      activeReads++;
      void transport.request('image', { sessionId, id: image.id }).then(({ mime, data }) => {
        if (cancelled) return;
        if (WEB_REMOTE_IMAGES.some(value => value === mime) && typeof data === 'string'
          && data.length <= Math.ceil(WEB_REMOTE_IMAGE_BYTES / 3) * 4 && /^[A-Za-z\d+/]+={0,2}$/u.test(data))
          setResult(`data:${mime};base64,${data}`);
        else setResult(null);
      }, () => { if (!cancelled) setResult(null); }).finally(() => { activeReads--; drainImages(); });
    };
    imageQueue.push(job);
    drainImages();
    return () => {
      cancelled = true;
      const index = imageQueue.indexOf(job);
      if (index !== -1) imageQueue.splice(index, 1);
    };
  }, [attempt, image.id, near, sessionId, transport]);
  return <span ref={anchor} className="conversation-image" data-nonquotable>
    {result ? <PreviewImage src={result} alt={name} language={language} openImage={openImage} onError={() => setResult(null)}/>
      : result === null ? <button type="button" className="android-image-placeholder" onClick={() => {
        setResult(undefined); retry(value => value + 1);
      }} aria-label={t(`重试加载图片 ${name}`, `Reload image ${name}`)}><ImageOff size={14}/><span>{name}</span></button>
        : <span className="android-image-placeholder"><LoaderCircle size={14} aria-hidden="true"/>{name}</span>}
  </span>;
}

function AndroidOutputs({ outputs, transport, sessionId, language }: Target & { outputs: WebRemoteOutput[] }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const active = useRef(false);
  const t = translate(language);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const save = async (output: WebRemoteOutput) => {
    if (busy || !output.file) return;
    setBusy(true); setStatus('');
    try {
      const { status } = await transport.request('saveOutput', { sessionId, ...output.file });
      if (active.current && status === 'saved') setStatus(t('已保存到手机。', 'Saved to this device.'));
    } catch (error) {
      if (active.current) setStatus(error instanceof Error && error.message === 'status-404'
        ? t('文件已不可用或超出下载上限。', 'The file is unavailable or exceeds the download limit.')
        : t('未能保存文件，请重试。', 'Could not save the file. Try again.'));
    } finally { if (active.current) setBusy(false); }
  };
  return <div data-nonquotable>
    <ArtifactStrip entries={outputs.map((item, index) => ({ ...item, id: item.file?.id ?? `desktop-${index}`, available: !!item.file }))}
      language={language} busy={busy} download onOpen={item => void save(item)} details={item => <>
        <div className="artifact-detail-path">{item.file?.name ?? t('在 Desktop 查看', 'View on Desktop')}</div>
        {item.file && <div className="artifact-options"><button type="button" disabled={busy} onClick={() => void save(item)}>
          <Download size={14}/>{t('保存到手机', 'Save to device')}</button></div>}
      </>}/>
    {status && <p className="web-reader-status" role="status">{status}</p>}
  </div>;
}

export function AndroidMessage({ transport, sessionId, language, openImage, ...props }: Target & {
  openImage: OpenConversationImage;
} & Pick<ComponentProps<typeof WebMessage>, 'message' | 'streaming' | 'onError' | 'references'>) {
  const outputs = props.message.outputs;
  const media = useMemo<WebMessageMedia>(() => ({
    openImage,
    renderImage: (image, alt) => <InlineImage key={image.id} image={image} alt={alt} openImage={openImage}
      language={language} transport={transport} sessionId={sessionId}/>,
    outputs: outputs?.length ? <AndroidOutputs outputs={outputs} transport={transport} sessionId={sessionId} language={language}/> : undefined,
  }), [language, openImage, outputs, sessionId, transport]);
  return <WebMessage {...props} keyboardAccess language={language} media={media}/>;
}

export function AndroidImagePreview({ image, language, close }: {
  image: ImageVisit; language: Language; close(): void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [actual, setActual] = useState(false);
  const t = translate(language);
  useLayoutEffect(() => {
    const element = modal.current!;
    element.showModal();
    return () => {
      if (element.open) element.close();
      if (image.anchor.isConnected) image.anchor.focus({ preventScroll: true });
    };
  }, [image]);
  const zoom = actual ? t('适应窗口', 'Fit to window') : t('原始大小', 'Actual size');
  const dismiss = t('关闭预览', 'Close preview');
  return <dialog ref={modal} className="android-image-dialog" aria-labelledby={heading} data-actual={actual} onClose={close}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="android-image-view">
      <header><strong id={heading}>{image.name}</strong>
        <button type="button" className="icon-button" aria-label={zoom} data-tooltip={zoom}
          onClick={() => setActual(value => !value)}>{actual ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}</button>
        <button type="button" className="icon-button" autoFocus aria-label={dismiss} data-tooltip={dismiss} onClick={close}><X size={18}/></button>
      </header>
      <div className="android-image-viewport" tabIndex={0} aria-label={image.name}><img src={image.src} alt={image.name} draggable={false}/></div>
    </section>
  </dialog>;
}
