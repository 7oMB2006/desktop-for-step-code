import { connectFrontendHost } from './dfsc-frontend.mjs';

const element = id => document.getElementById(id);
const permission = 'appearance.background.apply';
const status = value => { element('status').textContent = value; };
let session, items = [], selected, preview, busy = false;
let revision = sessionStorage.getItem('wallpaper-revision');
let storage, snapshot, pendingSelection, saving = false;
async function remember(id) {
  if (!snapshot) return;
  pendingSelection = id;
  if (saving) return;
  saving = true;
  try {
    while (pendingSelection) {
      const selectedId = pendingSelection;
      pendingSelection = undefined;
      if (snapshot.data.gallery?.selectedId === selectedId) continue;
      snapshot = await storage.write('plugin', snapshot.revision, {
        ...snapshot.data, gallery: { selectedId },
      });
    }
  } catch (error) {
    pendingSelection = undefined;
    snapshot = undefined;
    if (error.code === 'CONFLICT') snapshot = await storage.read('plugin').catch(() => undefined);
    if (!busy) status('Selection not saved. Reopen the gallery to reload preferences.');
  } finally { saving = false; }
}
const call = async (path, method = 'GET', body) => {
  const response = await fetch(path, { method, headers: { 'x-wallpaper-session': session ?? '',
    ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error((await response.json()).error);
  return response;
};
function draw() {
  const filter = element('search').value.trim().toLocaleLowerCase();
  const list = items.filter(item => item.title.toLocaleLowerCase().includes(filter));
  element('items').replaceChildren(...list.map(item => {
    const row = document.createElement('li'), button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${item.title} (${item.background?.mode ?? 'preview only'})`;
    button.setAttribute('aria-pressed', String(item === selected));
    button.onclick = () => { if (!busy) { void select(item); void remember(item.id); } };
    row.append(button);
    return row;
  }));
}
async function select(item) {
  selected = item;
  element('selection').hidden = false;
  element('title').textContent = item.title;
  element('apply').disabled = !item.background;
  element('restore').hidden = !revision;
  const image = element('preview');
  image.hidden = true;
  image.removeAttribute('src');
  if (preview) URL.revokeObjectURL(preview);
  draw();
  if (!item.preview) return;
  try {
    const response = await call(`/api/preview/${item.id}`);
    const bytes = await response.blob();
    if (selected === item) {
      preview = URL.createObjectURL(bytes);
      image.src = preview;
      image.hidden = false;
    }
  } catch { /* A deleted local preview does not invalidate the rest of the listing. */ }
}
async function refresh(initialId) {
  const { items: catalog } = await (await call('/api/catalog')).json();
  items = catalog;
  const selectedId = selected?.id ?? initialId;
  if (selectedId) {
    const matching = items.find(item => item.id === selectedId);
    if (matching) await select(matching);
    else { selected = undefined; element('selection').hidden = true; }
  }
  status(items.length ? `${items.length} wallpapers` : 'No local Wallpaper Engine projects found.');
  draw();
}
async function run(operation) {
  if (busy || !globalThis.dfscHost) return;
  busy = true;
  for (const button of ['apply', 'restore', 'refresh']) element(button).disabled = true;
  let offer;
  try {
    const input = operation === 'apply' ? await (await call('/api/offer', 'POST', { id: selected.id })).json()
      : { operation, revision };
    offer = input.offer;
    const result = await globalThis.dfscHost.invoke(crypto.randomUUID(), permission, input);
    if (!result.ok) {
      if (operation === 'restore' && result.error === 'STALE_CONTEXT') sessionStorage.removeItem('wallpaper-revision');
      throw new Error(result.error);
    }
    revision = result.value.revision;
    if (revision) sessionStorage.setItem('wallpaper-revision', revision);
    else sessionStorage.removeItem('wallpaper-revision');
    status(revision ? 'Background applied' : 'Original background restored');
  } catch (error) { status(error.message); }
  finally {
    if (offer) await call(`/api/offer/${offer}`, 'DELETE').catch(() => {});
    revision = sessionStorage.getItem('wallpaper-revision');
    busy = false;
    element('refresh').disabled = false;
    element('apply').disabled = !selected?.background;
    element('restore').disabled = false;
    element('restore').hidden = !revision;
  }
}
element('search').addEventListener('input', draw);
element('refresh').onclick = () => { if (!busy) void refresh().catch(error => status(error.message)); };
element('apply').onclick = () => { if (selected?.background) void run('apply'); };
element('restore').onclick = () => { if (revision) void run('restore'); };
try {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('dfsc-ticket');
  history.replaceState(null, '', location.pathname);
  if (!ticket || !globalThis.dfscHost) throw new Error('Open the gallery from DFSC.');
  ({ session } = await (await call('/api/session', 'POST', { ticket })).json());
  try {
    ({ storage } = await connectFrontendHost());
    snapshot = await storage?.read('plugin');
  } catch { /* Browsing and applying do not require saved preferences. */ }
  await refresh(snapshot?.data.gallery?.selectedId);
} catch (error) { status(error.message); }
