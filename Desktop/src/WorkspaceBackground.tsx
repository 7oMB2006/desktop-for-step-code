import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DesktopBridge } from './contracts';
import { workspaceBackgroundScheme, type BackgroundOptions, type CustomBackgroundState } from './custom-background';
import { hasStellarUi, resolveThemeBackground, type ThemeImage, type ThemePack } from './theme-packs';
import { ThemeWelcome } from './ThemeWelcome';
import './workspace-background.css';

export function StaticThemeImage({ image, brightness = 90 }: { image: ThemeImage; brightness?: number }) {
  const [failedSource, setFailedSource] = useState<string>();
  if (failedSource === image.dataUrl) return null;
  return <img className="theme-workspace-image" src={image.dataUrl} alt="" draggable={false}
    style={{ filter: `brightness(${brightness / 100})` }} onError={() => setFailedSource(image.dataUrl)}/>;
}

function PackImage({ id, load, brightness }: {
  id: string; load: DesktopBridge['themeImage']; brightness?: number;
}) {
  const [loaded, setLoaded] = useState<{ id: string; image: ThemeImage }>();
  useEffect(() => {
    let disposed = false;
    setLoaded(undefined);
    void load(id).then(image => { if (!disposed) setLoaded({ id, image }); }).catch(() => {});
    return () => { disposed = true; };
  }, [id, load]);
  return loaded?.id === id ? <StaticThemeImage image={loaded.image} brightness={brightness}/> : null;
}

export function hasEnabledCustomBackground(state?: CustomBackgroundState) {
  return Boolean(state?.available && !state.issue && state.options.enabled && state.image);
}

function AdjustedImage({ image, video, options, motion, paused, onError }: {
  image?: ThemeImage; video?: string; options: BackgroundOptions; motion: boolean; paused: boolean; onError(): void;
}) {
  const plane = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const element = player.current;
    if (!element) return;
    const adjust = () => {
      if (paused || document.hidden || !loaded) element.pause();
      else void element.play().catch(() => {});
    };
    adjust();
    document.addEventListener('visibilitychange', adjust);
    return () => { document.removeEventListener('visibilitychange', adjust); element.pause(); };
  }, [loaded, paused]);
  useEffect(() => {
    const element = plane.current;
    if (!element) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, x = 0, y = 0, targetX = 0, targetY = 0;
    const allowed = () => motion && !paused && !reduced.matches && !document.hidden && options.parallax > 0;
    const write = () => {
      element.style.setProperty('--background-x', `${x}px`);
      element.style.setProperty('--background-y', `${y}px`);
    };
    const stop = () => {
      cancelAnimationFrame(frame); frame = 0;
      x = y = targetX = targetY = 0; write();
    };
    const tick = () => {
      frame = 0;
      if (!allowed()) { stop(); return; }
      x += (targetX - x) * .18; y += (targetY - y) * .18;
      if (Math.abs(targetX - x) < .05 && Math.abs(targetY - y) < .05) {
        x = targetX; y = targetY; write(); return;
      }
      write(); frame = requestAnimationFrame(tick);
    };
    const move = (event: PointerEvent) => {
      if (!allowed() || event.pointerType === 'touch') return;
      targetX = (1 - 2 * Math.max(0, Math.min(1, event.clientX / innerWidth))) * options.parallax;
      targetY = (1 - 2 * Math.max(0, Math.min(1, event.clientY / innerHeight))) * options.parallax;
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const change = () => { if (!allowed()) stop(); };
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', change);
    reduced.addEventListener('change', change);
    return () => {
      stop();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', change);
      reduced.removeEventListener('change', change);
    };
  }, [motion, paused, options.parallax]);
  const padding = options.blur * 3 + options.parallax;
  const style = { objectFit: options.fit, objectPosition: `${options.positionX}% ${options.positionY}%`,
    filter: `brightness(${options.brightness / 100}) blur(${options.blur}px)` };
  return <div ref={plane} className="custom-background-plane" style={{
    inset: -padding, transform: `translate3d(var(--background-x, 0px), var(--background-y, 0px), 0) scale(${options.zoom / 100})`,
    transformOrigin: `${options.positionX}% ${options.positionY}%`,
  }}>
    {image ? <img className="theme-workspace-image" src={image.dataUrl} alt="" draggable={false} onError={onError} style={style}/>
      : video && <video ref={player} className="theme-workspace-image" src={video} preload="metadata"
        muted loop playsInline disablePictureInPicture disableRemotePlayback onError={onError}
        style={{ ...style, visibility: loaded ? undefined : 'hidden' }} onLoadedMetadata={event => {
          const { videoWidth: width, videoHeight: height, duration } = event.currentTarget;
          if (!width || !height || width > 4096 || height > 4096 || width * height > 8_847_360
            || !Number.isFinite(duration) || duration <= 0 || duration > 600) onError();
          else setLoaded(true);
        }}/>}
  </div>;
}

export function WorkspaceBackground({ pack, bridge, reading, motion, brightness, paused = false, override, customBackground }: {
  pack?: ThemePack; bridge: Pick<DesktopBridge, 'themeScene' | 'themePoster' | 'themeImage'>
    & Partial<Pick<DesktopBridge, 'customBackgroundImage' | 'pluginBackgroundImage' | 'pluginBackgroundFailed' | 'pluginBackgroundVisible' | 'onEvent'>>;
  reading: boolean; motion: boolean; brightness?: number; paused?: boolean;
  override?: ThemeImage; customBackground?: CustomBackgroundState;
}) {
  const load = bridge.customBackgroundImage;
  const plugin = customBackground?.plugin;
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [rejected, setRejected] = useState<string>();
  const [pluginImage, setPluginImage] = useState<{ revision: string; image: ThemeImage }>();
  const [videoLoaded, setVideoLoaded] = useState<string>();
  useEffect(() => {
    let active = true, observed = false;
    const detach = bridge.onEvent?.(event => {
      if (event.type === 'desktop_background_visibility') { observed = true; setVisible(event.visible === true); }
    });
    void bridge.pluginBackgroundVisible?.().then(visible => { if (active && !observed) setVisible(visible); }).catch(() => {});
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const changed = () => setReduced(media.matches);
    media.addEventListener('change', changed);
    return () => { active = false; detach?.(); media.removeEventListener('change', changed); };
  }, [bridge]);
  const offered = plugin && rejected !== plugin.revision && (plugin.kind === 'image'
    ? resolveThemeBackground(pack, 'image-v1').overridden : !pack && motion && !reduced) ? plugin : undefined;
  const fail = (revision: string) => {
    setRejected(revision);
    void bridge.pluginBackgroundFailed?.(revision).catch(() => {});
  };
  useEffect(() => {
    let active = true;
    setPluginImage(undefined);
    if (offered?.kind === 'image') {
      const revision = offered.revision;
      void bridge.pluginBackgroundImage?.(revision).then(image => {
        if (active) setPluginImage({ revision, image });
      }).catch(() => { if (active) fail(revision); });
    }
    return () => { active = false; };
  }, [bridge, offered?.revision, offered?.kind]);
  const assetImage = offered?.revision === pluginImage?.revision ? pluginImage?.image : undefined;
  const video = offered?.kind === 'video' && (visible && !paused || videoLoaded === offered.revision) ? offered : undefined;
  useEffect(() => { setVideoLoaded(video?.revision); }, [video?.revision]);
  const eligible = hasEnabledCustomBackground(customBackground) && Boolean(load) && resolveThemeBackground(pack, 'image-v1').overridden;
  const revision = eligible ? customBackground?.image?.revision : undefined;
  const [personal, setPersonal] = useState<{ revision: string; load: typeof load; image?: ThemeImage }>();
  useEffect(() => {
    let disposed = false, decoder: HTMLImageElement | undefined;
    setPersonal(undefined);
    if (revision && load) void load(revision).then(image => {
      if (disposed) return;
      decoder = new Image();
      decoder.onload = () => { if (!disposed) setPersonal({ revision, load, image }); };
      decoder.onerror = () => { if (!disposed) setPersonal({ revision, load }); };
      decoder.src = image.dataUrl;
    }).catch(() => { if (!disposed) setPersonal({ revision, load }); });
    return () => {
      disposed = true;
      if (decoder) { decoder.onload = null; decoder.onerror = null; decoder.removeAttribute('src'); }
    };
  }, [revision, load]);
  const personalImage = personal && personal.revision === revision && personal.load === load ? personal.image : undefined;
  const resolved = resolveThemeBackground(pack, override || personalImage || assetImage ? 'image-v1' : undefined);
  const renderer = resolved.renderer;
  const background = video ? 'video-v1' : pack || override || personalImage || assetImage ? renderer : undefined;
  useLayoutEffect(() => {
    if (!background) return;
    document.documentElement.dataset.themeBackground = background;
    return () => { delete document.documentElement.dataset.themeBackground; };
  }, [background]);
  const surfaces = !hasStellarUi(pack) ? (video || assetImage ? offered?.options
    : resolved.overridden && personalImage ? customBackground?.options : undefined) : undefined;
  useLayoutEffect(() => {
    if (!surfaces) return;
    const root = document.documentElement;
    const values = {
      '--background-content-opacity': `${100 - surfaces.contentTransparency}%`,
      '--background-sidebar-opacity': `${100 - surfaces.sidebarTransparency}%`,
      '--background-panel-opacity': `${100 - surfaces.panelTransparency}%`,
      '--background-composer-opacity': `${100 - surfaces.composerTransparency}%`,
      '--background-surface-blur': `${surfaces.surfaceBlur}px`,
    };
    for (const [key, value] of Object.entries(values)) root.style.setProperty(key, value);
    root.dataset.customBackgroundSurfaces = 'true';
    return () => {
      delete root.dataset.customBackgroundSurfaces;
      for (const key of Object.keys(values)) root.style.removeProperty(key);
    };
  }, [surfaces]);
  const resourceKey = pack ? `${pack.id}:${pack.revision ?? pack.version}` : 'builtin';
  if (video) return <div className="theme-workspace-background" data-background-renderer="video-v1" data-reading={reading} aria-hidden="true">
    <AdjustedImage key={video.revision} video={`${workspaceBackgroundScheme}://active/${video.revision}`}
      options={video.options} motion={motion} paused={paused || !visible} onError={() => fail(video.revision)}/>
  </div>;
  if (renderer === 'solid-v1') return null;
  if (renderer === 'stellar-v1' && pack) return <div className="stellar-workspace-scene" data-reading={reading} aria-hidden="true">
    <ThemeWelcome key={resourceKey} id={pack.id} load={bridge.themeScene} loadPoster={bridge.themePoster} motion={motion}
      brightness={brightness} ambient={reading} paused={paused} workspace/>
  </div>;
  return <div className="theme-workspace-background" data-background-renderer="image-v1" data-reading={reading} aria-hidden="true">
    {assetImage && offered
      ? <AdjustedImage key={offered.revision} image={assetImage} options={offered.options} motion={motion} paused={paused}
        onError={() => fail(offered.revision)}/>
      : resolved.overridden && personalImage && customBackground
      ? <AdjustedImage image={personalImage} options={customBackground.options} motion={motion} paused={paused}
        onError={() => setPersonal(revision ? { revision, load } : undefined)}/>
      : resolved.overridden && override
      ? <StaticThemeImage image={override} brightness={brightness}/>
      : pack ? <PackImage key={resourceKey} id={pack.id} load={bridge.themeImage} brightness={brightness}/> : null}
  </div>;
}
