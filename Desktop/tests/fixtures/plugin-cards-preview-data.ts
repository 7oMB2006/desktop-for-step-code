/// <reference types="vite/client" />
import type { CapabilityCatalog, CapabilityPlugin, PluginPackage } from '../../src/capabilities';
import bvrLogo from './plugin-center-assets/bvr-update.png?inline';
import audioLogo from './plugin-center-assets/stepaudio.png?inline';
import themeLogo from '../../../theme-marketplace/plugins/stellar-cruise/icon.png?inline';

export const cardsPreview = new URLSearchParams(location.search).get('cards') === '1';

export function pluginCardsCatalog(): CapabilityCatalog {
  const community = 'dfsc-community';
  const pkg = (id: string, extras: Partial<PluginPackage>): PluginPackage => ({
    ref: `fixture-${id}`, provenance: 'recorded', documentation: {}, tutorials: [], links: [], warnings: [], ...extras,
  });
  const plugin = (id: string, name: string, version: string, description: string, extras: Partial<CapabilityPlugin>): CapabilityPlugin =>
    ({ id, name, version, description, icon: { kind: 'step' }, mcpServers: [], warnings: [], ...extras });
  const market = { marketplace: community, installationSource: { status: 'recorded' as const, marketplaces: [community] } };
  const checkedAt = '2026-11-09';
  const plugins = [
    plugin('bilibili-video-research', 'Bilibili Video Research', '0.2.0',
      '基于字幕、语音和画面研究哔哩哔哩视频。可沿用 DFSC 会话账户与模型，也可独立配置。需另装 BVR 本体。', {
        ...market, repository: 'https://github.com/7oMB2006/Bilibili-Video-Research', mcpServers: ['bvr'],
        icon: { kind: 'png', dataUrl: bvrLogo },
        package: pkg('bilibili-video-research', { author: '7oMB2006', categories: ['research', 'audio-video'],
          documentation: { readme: 'README.md' }, requirements: { dfsc: '0.6.0',
            external: [{ name: 'BVR 本体' }, { name: 'Node.js' }, { name: '模型访问与额度' }, { name: '媒体处理工具', optional: true }] },
          stars: { status: 'fresh', count: 20, checkedAt } }),
      }),
    plugin('dfsc-stepaudio', '阶跃 StepAudio 语音', '0.4.0',
      '阶跃 StepAudio 语音合成 MCP 服务：文本转语音、音色列表和音色复刻，附带可选 WebUI 工作台。', {
        ...market, mcpServers: ['stepaudio'], icon: { kind: 'png', dataUrl: audioLogo },
        package: pkg('dfsc-stepaudio', { author: 'dfsc-StepAudio contributors', categories: ['audio-video', 'automation'],
          requirements: { dfsc: '>=1.0.0 <1.1.0', external: [{ name: 'Node.js' }, { name: '模型访问与额度' }] },
          frontends: [{ id: 'workbench', title: 'StepAudio WebUI', entry: 'index.html', surfaces: ['sidebar'] }] }),
      }),
    plugin('playwright', 'Playwright', '0.1.0',
      'Microsoft 提供的浏览器自动化与端到端测试 MCP 服务，支持访问网页、截图、表单填写和浏览器测试。', {
        repository: 'https://github.com/microsoft/playwright-mcp', mcpServers: ['browser'],
        package: pkg('playwright', { provenance: 'unknown', stars: { status: 'fresh', count: 40000, checkedAt } }),
      }),
    plugin('relatum', 'Relatum 学习画布', '0.3.0',
      '在 DFSC 中增量构建 Relatum 学习图谱，补齐节点，并请求 Desktop 打开并定位。', {
        marketplace: 'relatum-local-market', mcpServers: ['relatum'],
        package: pkg('relatum', { requirements: { external: [{ name: 'Relatum 画布目录', optional: true }, { name: 'Relatum 客户端', optional: true }] },
          categories: ['knowledge', 'automation'] }),
      }),
    plugin('stellar-cruise', '星辰巡航', '0.2.0',
      '适用于 DFSC 1.x 的双龙星海动态主题，搭配石墨阅读面板与铅笔细线。安装后在外观设置中启用。', {
        ...market, icon: { kind: 'png', dataUrl: themeLogo },
        package: pkg('stellar-cruise', { author: '7oMB2006', categories: ['themes'], dataOnlyTheme: true,
          requirements: { dfsc: '^1.0.0', external: [] } }),
      }),
    plugin('steppage', 'StepPage', '1.0.0',
      '在 StepFun Page 发布和管理静态网站。支持上传本地目录或 ZIP、查看站点和版本、发布回滚，以及生成预览链接。', {
        mcpServers: ['steppage'], installationSource: { status: 'matched', marketplaces: ['builtin'] },
      }),
  ];
  return {
    plugins, available: plugins.filter(item => item.marketplace === community).map(item => ({
      name: item.id, displayName: item.name, marketplace: community, version: item.version, description: item.description,
      icon: item.icon, repository: item.repository, package: item.package, installed: true, installedId: item.id,
    })),
    marketplaces: [{ name: community, kind: 'git', origin: 'https://github.com/7oMB2006/dfsc-community-plugins' }],
    mcp: plugins.flatMap(item => item.mcpServers.map(name => ({
      name: `${item.id}__${name}`, source: 'plugin', pluginId: item.id, transport: 'stdio', enabled: true, configurable: true,
    }))),
    skills: [], warnings: ['MCP declarations saved for stepaudio; the server starts after Step restarts.'],
  };
}
