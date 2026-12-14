import { createRoot } from 'react-dom/client';
import { nativeTransport } from './native';
import { useAndroidPreferences } from './preferences';
import { AndroidRemote } from './Workbench';

const transport = nativeTransport();
const root = document.getElementById('root')!;
function Workbench() {
  const prefs = useAndroidPreferences();
  return <AndroidRemote transport={transport} prefs={prefs}/>;
}
if (typeof HTMLElement.prototype.showPopover === 'function' && typeof crypto.randomUUID === 'function') {
  createRoot(root).render(<Workbench/>);
} else {
  document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  root.textContent = navigator.language.startsWith('zh') ? '请更新 Android System WebView，再重新打开 DFSC Remote。'
    : 'Update Android System WebView, then reopen DFSC Remote.';
  transport.subscribe(state => { if (state.presentation !== undefined) transport.presented?.(state.presentation); });
}
