import type { AppUpdateState } from './contracts';

export function updatePlatform(platform: string, source: AppUpdateState['source'], language: string) {
  const zh = language === 'zh';
  if (platform === 'linux') return { supportsInstaller: false, missingPackage: zh
    ? 'Linux x64 实验版暂不支持应用内更新。请查看发布说明。'
    : 'The Linux x64 experimental archive does not support in-app updates. View the release notes.' };
  if (platform !== 'win32' && platform !== 'darwin') return { supportsInstaller: false, missingPackage: zh
    ? '当前平台不支持应用内更新。请查看发布说明。' : 'This platform does not support in-app updates. View the release notes.' };
  const label = platform === 'darwin' ? 'macOS Apple Silicon' : 'Windows x64';
  return { supportsInstaller: true, missingPackage: source === 'release-feed'
    ? zh ? `请在发布页核对 ${label} 安装包。` : `Check the releases page for a ${label} installer.`
    : zh ? `此版本暂未提供 ${label} 安装包。` : `This release has no ${label} installer yet.` };
}
