export type SettingsCategory = readonly [id: string, label: string, alternateLabel: string];

export const runtimeExecutionSetting = {
  anchor: 'runtime-execution',
  zh: '常驻 Runtime',
  en: 'Resident runtime',
} as const;

const entries = [
  ['workers', 'dispatch', '外部 Agent 派工', 'External agent dispatch', '配对 接入 授权 连接 ACP pairing permissions'],
  ['device-storage', 'ledger', '派工账本', 'Dispatch ledger', '派工存储 百工 外部 Agent 回收 worker storage replies'],
  ['model-routing', 'routing-auxiliary', '辅助模型池', 'Auxiliary pool', '默认辅助模型 小模型 utility routing default auxiliary model'],
  ['model-routing', 'routing-title', '会话标题用途', 'Session title routing', '自动生成标题'],
  ['model-routing', 'routing-next', '回复后预测下一句', 'Suggest a follow-up', '下一条建议 prompt suggestions'],
  ['model-routing', 'routing-completion', '输入时补全草稿', 'Complete drafts as I type', 'Tab 自动补全 隐私 历史输入 autocomplete prediction'],
  ['model-routing', 'routing-decision', '建议筛选模型', 'Suggestion classifier', '决策模型池 decision pool Jev TypeSafe'],
  ['model-routing', 'routing-worker', '百工模型池', 'Worker model pool', '派工 思考强度 worker effort'],
  ['account', 'usage', '用量统计', 'Usage overview', 'token 用量 消耗'],
  ['web-search', '', '搜索顺序', 'Search order', '阶跃 Tavily Exa Brave 博查 Bocha SearXNG 降级 优先级 fallback'],
  ['browser', 'browser-profiles', '浏览器资料', 'Browser profiles', 'Cookie 登录 站点数据 sign-in storage'],
  ['browser', 'browser-presets', 'Agent 打开预设', 'Agent opening presets', '匿名 会话 站点 anonymous website'],
  ['memory', 'memory-policy', '跨会话记忆（实验性）', 'Cross-session memory (Experimental)', '项目 召回 个人偏好 自动整理 识别日常约定 记忆与隐私 recall learn from conversation preferences'],
  ['memory', 'memory-entries', '管理记忆', 'Manage memories', '更正 忘记 清空 决策 删除 forget clear decisions'],
  ['integrations', 'github-accounts', 'GitHub 账户', 'GitHub accounts', '代码协作 令牌 连接 断开 重连 token credentials connect reconnect disconnect'],
  ['integrations', 'gitlab-accounts', 'GitLab 账户', 'GitLab accounts', '代码协作 自托管 私有部署 令牌 连接 token credentials self-managed connect'],
  ['subagents', '', '子代理模型', 'Subagent models', '自定义 角色 提示词 内置角色 思考强度 agent role model tools thinking effort'],
  ['hooks', 'hook-rules', 'Hook 规则', 'Hook rules', '钩子 自动化 项目授权 插件 工具进度 本地提醒 automation project plugin progress notification'],
  ['hooks', 'hook-import', '导入项目 Hooks', 'Import project Hooks', '钩子 导入 预览 工作区 workspace preview'],
  ['hooks', 'hook-runs', 'Hook 执行记录', 'Hook activity', '钩子 运行 送达 历史 日志 run delivery history audit'],
  ['hooks', 'hook-runtime-grants', '事件处理器与保护', 'Event handlers and protections', '钩子 项目授权 拦截 阻止 handler grants block'],
  ['hooks', 'hook-local-scripts', '可信本地脚本', 'Trusted local scripts', '钩子 cjs 本机 授权 script local'],
  ['hooks', 'hook-action-resources', 'Hook 动作资源', 'Hook action resources', '钩子 配方 程序 目的地 HTTP command recipe endpoint'],
  ['hooks', 'hook-runtime-activity', 'Hook 处理器活动', 'Hook handler activity', '钩子 执行 日志 history audit'],
  ['general', 'approvalNotifications', '审批请求通知', 'Approval request notifications', '审批 提醒 banner'],
  ['general', 'completionNotifications', '任务完成通知', 'Task completion notifications', '提醒 banner'],
  ['general', 'completionSound', '完成提示音', 'Completion sound', '声音 音效 铃声 audio'],
  ['general', 'session-order', '会话排序', 'Session order', '左栏 固定顺序 最近更新 sidebar sort'],
  ['general', 'auto-session-title', '自动生成会话标题', 'Generate session titles automatically', '自动命名 首句 额度 naming quota'],
  ['general', 'session-title-model', '会话标题模型', 'Session title model', '供应商 step plan provider naming'],
  ['general', runtimeExecutionSetting.anchor, runtimeExecutionSetting.zh, runtimeExecutionSetting.en,
    '常驻后端 冷切 共享进程 执行模式 CLI session execution shared host'],
  ['general', 'context-maintenance', '上下文整理', 'Context maintenance', '上下文压缩 token compaction 上下文摘要目标长度 生成摘要时的推理上限 摘要推理上限 context summary target length maximum reasoning effort for summarization thinking'],
  ['general', 'tool-search', '工具搜索', 'Tool Search', '实验性 experimental 渐进式披露 按需加载 deferred tools'],
  ['general', 'repeat-guards', '重复防护', 'Repetition guards', '跨轮 工具调用 推理 单次回复 repeat guard'],
  ['general', 'speech', '语音听写', 'Voice dictation', '语音输入 麦克风 speech microphone'],
  ['general', 'network', '网络', 'Network', '代理 proxy'],
  ['general', 'language', '语言', 'Language', '中文 英文 locale'],
  ['general', 'diagnostics', '导出脱敏诊断', 'Export diagnostics', '日志 logs'],
  ['appearance', 'theme', '主题', 'Theme', '颜色 深色 浅色 dark light'],
  ['appearance', 'typography', '文字与排版', 'Typography', '字体 字号 行距 font'],
  ['about', 'build-info', '构建版本', 'Build information', 'Desktop 版本 Step Code 上游 基线 commit version'],
  ['about', 'app-updates', '版本更新', 'Updates', '检查更新 下载更新 更新通道 自动检查 installer update channel'],
] as const;

export function searchSettings(query: string, categories: readonly SettingsCategory[], language: 'zh' | 'en',
  { runtimeExecution = false, workerLedger = false, runtimeV030 = false }: { runtimeExecution?: boolean; workerLedger?: boolean; runtimeV030?: boolean } = {}) {
  const normalized = query.normalize('NFKC').trim().toLowerCase();
  if (!normalized) return [];
  const terms = normalized.split(/\s+/);
  return categories.flatMap(([category, categoryLabel, otherCategoryLabel]) =>
    [{ category, categoryLabel, anchor: '', label: categoryLabel, text: category === 'device-storage'
      ? `${otherCategoryLabel} 本机数据 磁盘 缓存 清理 缓存清理 清理缓存 存储位置 本地插件目录 local data disk cache cleanup storage locations local plugins`
      : category === 'ssh' ? `${otherCategoryLabel} 远端主机 远端宿主 管理设备 远端项目 远端模型服务 remote host device project model services`
      : otherCategoryLabel },
      ...entries.filter(([id, anchor]) => id === category && (anchor !== runtimeExecutionSetting.anchor || runtimeExecution)
        && (runtimeV030 || !['tool-search', 'repeat-guards'].includes(anchor))
        && (anchor !== 'ledger' || workerLedger))
        .map(([, anchor, zh, en, aliases]) => ({
          category, categoryLabel, anchor, label: language === 'zh' ? zh : en, text: `${zh} ${en} ${aliases}`,
        }))].flatMap(result => {
      const label = result.label.normalize('NFKC').toLowerCase();
      const ownText = `${label} ${result.text}`.normalize('NFKC').toLowerCase();
      const text = `${ownText} ${categoryLabel} ${otherCategoryLabel}`.normalize('NFKC').toLowerCase();
      return terms.every(term => text.includes(term)) && terms.some(term => ownText.includes(term))
        ? [{ ...result, rank: label === normalized ? 0 : label.includes(normalized) || category === 'device-storage' ? 1 : 2 }]
        : [];
    })).sort((a, b) => a.rank - b.rank);
}
