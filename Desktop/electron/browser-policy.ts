import type { BrowserBounds, BrowserHandoffMode } from '../src/contracts';
import { publicBrowserSite } from './public-browser-policy';
import type { PermissionPreset } from './permission-status';

export const MAX_BROWSER_TABS = 12;

export function autoApproveLocalPreview(preset: PermissionPreset | undefined, run?: { stoppedByUser?: boolean }) {
  return preset === 'full-access' && !!run && !run.stoppedByUser;
}

export function autoApprovePublicSite(preset: PermissionPreset | undefined,
  run: { stoppedByUser?: boolean; publicSite?: string } | undefined,
  scope: Extract<AutomationScope, { kind: 'public' }>) {
  if (!run || run.stoppedByUser) return false;
  if (run.publicSite === scope.site) return true;
  // An Agent profile preset is not anonymous. Preserve its first-site rule.
  return preset === 'full-access' && (!run.publicSite || scope.signedIn === false);
}

export function browserUrl(input: unknown): string {
  if (typeof input !== 'string' || input.length > 8192) throw new Error('Invalid browser address');
  let value = input.trim();
  if (value === 'about:blank') return value;
  if (!value || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error('Invalid browser address');
  if (/^(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/iu.test(value)) value = `http://${value}`;
  else if (!/^[a-z][a-z\d+.-]*:/iu.test(value)) value = `https://${value}`;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password)
    throw new Error('Only HTTP and HTTPS addresses without credentials are supported');
  return url.href;
}

export function browserNavigation(url: string): boolean {
  try { return browserUrl(url) === url; } catch { return false; }
}

export function browserHandoffOrigin(url: string): string | undefined {
  if (url !== 'about:blank' && browserNavigation(url)) return new URL(url).origin;
}

export function browserPreviewUrl(input: unknown): string {
  if (typeof input === 'string' && /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/iu.test(input.trim())) {
    const url = new URL(browserUrl(input));
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.href;
  }
  throw new Error('Preview requires an explicit local HTTP URL (localhost, 127.0.0.1, or [::1])');
}

export type AutomationScope = { kind: 'local'; origin: string } | { kind: 'public'; site: string; signedIn?: boolean }
  | { kind: 'attached'; origin: string; mode: BrowserHandoffMode };

export function browserAutomationTarget(input: unknown): { url: string; scope: AutomationScope } {
  try {
    const url = browserPreviewUrl(input);
    return { url, scope: { kind: 'local', origin: new URL(url).origin } };
  } catch {
    if (typeof input === 'string' && /^https:\/\//i.test(input.trim())) {
      const url = browserUrl(input);
      const site = publicBrowserSite(url);
      if (site) return { url, scope: { kind: 'public', site } };
    }
  }
  throw new Error('Use an explicit loopback HTTP preview URL or a public HTTPS website');
}

export function automationNavigation(url: unknown, scope: AutomationScope) {
  if (typeof url !== 'string' || !browserNavigation(url)) return false;
  return scope.kind === 'public' ? publicBrowserSite(url) === scope.site : new URL(url).origin === scope.origin;
}

export function browserBounds(input: unknown, width: number, height: number): BrowserBounds | null {
  if (input === null) return null;
  if (!input || typeof input !== 'object') throw new Error('Invalid browser bounds');
  const { x, y, width: w, height: h } = input as BrowserBounds;
  if (![x, y, w, h].every(value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 100000)
    || w < 0 || h < 0) throw new Error('Invalid browser bounds');
  const left = Math.max(0, Math.round(x));
  const top = Math.max(0, Math.round(y));
  const right = Math.min(width, Math.round(x + w));
  const bottom = Math.min(height, Math.round(y + h));
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
