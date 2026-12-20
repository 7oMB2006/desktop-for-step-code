import { ArrowUp, Folder, HardDriveDownload, Power, X } from 'lucide-react';
import { useState } from 'react';
import type { SshDeployment, SshValue, SshWorkspaceBridge } from './ssh-workspace';
import type { useSshWorkspace } from './ssh-workspace-state';

export function SshDeviceSetup({ bridge, workspace, zh }: { bridge: SshWorkspaceBridge; workspace: ReturnType<typeof useSshWorkspace>; zh: boolean }) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const { host, connection, connecting, retry, report } = workspace;
  const [info, setInfo] = useState<SshDeployment>();
  const [folder, setFolder] = useState<SshValue<'project.browse'>>();
  const [path, setPath] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!host || connecting || retry || connection && !connection.managed) return null;
  const task = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    workspace.clearIssue();
    try { await operation(); } catch (error) { if (workspace.isSelected(host.id, connection?.id)) report(error); }
    finally { setBusy(false); }
  };
  const browse = (path: string) => void task(async () => {
    const result = await bridge.call(connection!.id, 'project.browse', { epoch: connection!.epoch, path });
    setFolder(result); setPath(result.cwd);
  });
  const installable = info && info.installed !== 'manual' && info.digest && info.digest !== info.current;
  return <div className="ssh-setup" aria-busy={busy}>
    {!connection && !info && <button disabled={busy} onClick={() => void task(async () => setInfo(await bridge.deployment(host.id)))}>
      <HardDriveDownload size={15}/>{t('检查宿主安装', 'Check host installation')}</button>}
    {info && <>
      <span>{info.target} · {info.installed === 'manual' ? t('手工部署，不接管', 'Manual installation, unmanaged') :
        !info.digest ? t('此客户端未附带对应平台的安装包', 'No matching bundle in this client') :
        !installable ? t('已安装匹配版本', 'Matching version installed') :
        info.current ? t('切换到客户端随附版本会重启空闲宿主，影响所有连接', 'Switching bundles restarts the idle host for all clients') :
        t('安装到 ~/.local/share/dfsc-ssh，使用独立远端账号配置', 'Install in ~/.local/share/dfsc-ssh with a separate remote profile')}</span>
      {installable && <>
        {!info.current && <input aria-label={t('首个项目绝对路径', 'First project absolute path')} placeholder="/Users/name/project"
          spellCheck={false} value={path} disabled={busy} onChange={event => setPath(event.target.value)}/>}
        <button className="primary" title={`SHA256: ${info.digest}`} disabled={busy || !info.current && !path.startsWith('/')}
          onClick={() => void task(async () => {
            await bridge.install(host.id, info.digest!, info.current, path);
            if (workspace.isSelected(host.id)) await workspace.connect();
          })}>{busy ? t('正在传输和校验', 'Transferring and verifying') : info.current ? t('确认更新并启动', 'Update and start') : t('确认安装并启动', 'Install and start')}</button>
      </>}
      <button className="icon-button" aria-label={t('关闭检查', 'Close inspection')} disabled={busy} onClick={() => setInfo(undefined)}><X size={15}/></button>
    </>}
    {connection && <>
      {!folder && <button disabled={busy} onClick={() => browse('')}><Folder size={15}/>{t('添加远端项目', 'Add remote project')}</button>}
      <button disabled={busy} onClick={() => {
        if (!confirm) { setConfirm(true); return; }
        void task(async () => {
          await bridge.call(connection.id, 'host.stop', { epoch: connection.epoch });
          await workspace.disconnect();
        });
      }}><Power size={15}/>{confirm ? t('确认停止所有客户端共享的空闲宿主', 'Confirm stop idle host for all clients') : t('停止宿主', 'Stop host')}</button>
      {confirm && <button onClick={() => setConfirm(false)}>{t('取消', 'Cancel')}</button>}
      {folder && <div className="ssh-folder-picker">
        <button className="icon-button" aria-label={t('上级目录', 'Parent directory')} disabled={busy || !folder.parent}
          onClick={() => browse(folder.parent!)}><ArrowUp size={15}/></button>
        <input value={path} aria-label={t('远端目录', 'Remote directory')} disabled={busy} onChange={event => setPath(event.target.value)}/>
        <button disabled={busy || path === folder.cwd && !folder.parent} onClick={() => {
          if (path !== folder.cwd) return browse(path);
          void task(async () => {
            const project = await bridge.call(connection.id, 'project.register', { epoch: connection.epoch, path, actionId: crypto.randomUUID() });
            if (!workspace.isSelected(host.id, connection.id)) return;
            setFolder(undefined); workspace.refresh(); workspace.selectProject(project.id);
          });
        }}>{path !== folder.cwd ? t('前往', 'Go') : t('登记此目录', 'Register folder')}</button>
        <button className="icon-button" aria-label={t('关闭目录选择', 'Close folder picker')} onClick={() => setFolder(undefined)}><X size={15}/></button>
        <div>{folder.folders.map(item => <button key={item} disabled={busy} title={item} onClick={() => browse(item)}>
          <Folder size={14}/>{item.slice(folder.cwd.length + 1)}</button>)}
          {folder.truncated && <small>{t('目录较多，列表仅显示部分结果。', 'Only part of this directory is listed.')}</small>}</div>
      </div>}
    </>}
  </div>;
}
