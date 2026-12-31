# Step Code v0.3.0 桌面能力映射审计

## 同分支实现与验证（2026-12-30）

以下七项在 `feat/baigong-optimization` 上实现。下文原始审计保留为改动前对照，不能用其中旧暂存包的数据代表新构建。

Preview 7 复验：第 17 层 `desktop-resident-child-cwd.patch` 后的树为 `00b111032cfacb43f0d8ab3386f971a199e4f7a8`。Windows x64 隔离常驻进程使用模拟模型，在带中文和空格的子目录完成审批后写入，审批路径相对父项目；兄弟目录、目录联接、缺失目录和普通文件均被拒绝。协议测试 20 通过、1 跳过，上游测试 1273 通过、8 跳过。以下 16 层记录是较早阶段的结果。

| 能力 | 当前行为 |
| --- | --- |
| Tool Search | 设置 → 常规 → 工具搜索（桌面实验性标识）。默认关闭，支持自动、本地、原生。显示命中名单和实际执行目标；未放宽目标审批。 |
| 重复防护 | 跨轮工具、跨轮推理、单轮重复独立开关，默认开、关、开。 |
| 摘要 | 上下文整理 → 高级设置，摘要目标默认 16000、推理上限默认 low。触发阈值重置不改这两项。配置按单字段、版本校验写入；下次启动会话运行时生效，项目仍可覆盖。 |
| Google | Gemini 原生预设与既有 OpenAI 兼容预设并存。原生连接使用独立凭据作用域，支持列表分页、连接测试、辅助文本和 SDK 流式生成。项目记忆仍不向未适配协议注入。 |
| 对话撤回 | 已连接、空闲的本地主会话通过最后一条用户消息的按钮或 `/undo` 确认，恢复文字和图片，不自动提交。非空草稿、未完成任务、远端占用等会拦截。仅在两端文件清单一致且桌面有可用快照时展示文件选项。文件还原和对话提交分两步，后一步失败时提示核对，不能假设跨进程原子性；已有引用、文件引用不保证重建为独立编辑控件。 |
| 官方插件 | Resident 启动前通过管理进程执行上游逐项检查。已处理的可选插件被卸载后不重装；标记损坏时中止此次准备。 |
| 多技能 | 真实消息记录中的技能按位置分别折叠展示，保留原始输入。Goal 允许带正文的技能前缀，拒绝其他命令和与单次 Ultracode 同时使用。 |

Windows x64 以 Node 24.16.0 重放 16 层，保留图片层 `d792dc0f`，增加 `desktop-prompt-undo.patch` 后首轮验证树 `96626416596cf4bc6dad5242c6cf8a00f1e0a0d5`。`--rehearse-v030` 独立暂存、目录包和隐藏双启动检查通过。没有替换开发目录原有的 `Desktop/runtime`。

- 类型检查和桌面构建通过。定向测试 437 项，434 通过、3 跳过。设置页单独跑过浅色、深色、窄布局、焦点和保存重开。Google 适配器使用本地模拟响应。
- 新暂存包 CLI / Resident 均验证 `off` 和 `local` 的调用、撤回预览、过期与跨会话拒绝、重复提交拒绝。多技能 CLI 覆盖普通输入、插队、排队与重开，Goal 仅测桌面转发。
- 本机 `Desktop/test-results/tool-search-audit/` 下 `admin-probe.mjs` 测新档、旧档、卸载、损坏标记；`electron-probe.mjs` 使用合成历史和文件快照，模拟原生确认框选择，验证按钮取消、`/undo`、文字和 PNG、保留上一轮、两种文件范围及重复拒绝。这些本机探针不随仓库分发。
- 未验证真实服务商计费、缓存、原生搜索、崩溃恢复、安装升级和 macOS。未改上游提交或既有 MCP 隔离策略。

### 本地复审修复

修复后重放树 `0cb52333821ca3c6476f318b4b99dbe118cdda47`。历史图片需要按条目读取时不复用缺图预览，百工按当前私有会话和代次读取。插件升级新增前端权限不继承授权，Git 市场首次校验失败不发布来源并清理本次缓存。

撤回先预留输入框并加密保存原消息，运行时提交后才填入。恢复限于相同会话文件和匹配的活动分支，已发送、主动清空或删除会话后不再恢复。保留的是撤回时的原文和图片，不是后续每次编辑的自动保存。未完成的对话确认可补记，不从历史重放文件操作。

Windows 隐藏隔离目录包使用合成数据验证：文件还原后重启恢复文字和 PNG；仅撤回对话后模拟缺失确认记录，重启补确认；确认期间文件被外部修改时保留文件、对话和原输入，重启不误填。未模拟真实断电、磁盘故障或跨平台密钥迁移。

## 改动前审计

**建议：保留 Tool Search 默认关闭，优先补可观察性和双路径实验入口。** 大目录能显著缩短首请求，但一次搜索的额外往返可能抵消收益。另先验证旧档案的官方插件升级路径。

## 范围

- 对照上游 `5309624..ed1d6c0` 的 21 个非合并 `feat` 提交，按用户可感知能力追踪重点路径，不是所有变更的逐行认证。上游路径均指 `ed1d6c0`。
- DFSC 工作树基线 `6ae04dc0`，有并行改动。实测 Windows `Desktop/runtime` 暂存包：上游 `ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239`，补丁树 `b135d8b5a9b446a627aabf8c262ee001f5f32689`，`step.js` SHA-256 `6bee2c9bf8b4196522293916b110eb9cf7ffb6ffd65688ec8f8ee2d146e8b6b2`。未重建工作树内更新的补丁，未验证安装包、macOS 或 Electron 界面。
- 上次切换记录 `patches/public-ed1d6c0/CUTOVER.zh-CN.md:396` 的 28 → 27 是工具数量，不是 token 节省。本次分别测首请求与完成同一任务的全部请求。

## Tool Search 映射

上游 `e0117e8` 引入，`762e873` 移除 `find_tools` 并保留编排工具。`[tools].tool_search_mode` 默认 `off`；`auto` 先看原生能力及其默认启用标志，否则支持函数调用时走 `local`，再否则关闭。它不按目录大小决策。强制 `native` 不支持时会拒绝；钉点原生路径看 Anthropic Messages 及模型能力，不应仅凭兼容接口推断。

| 对象 | 映射与边界 |
| --- | --- |
| CLI / Resident | 两者都实测读取隔离 profile 的 `config.toml`；未见桌面专用设置。还要考虑受信任项目配置和启动覆盖。Resident 独立启动，只改 CLI 参数不够；不能假设已有会话热更新。 |
| MCP / 插件 | 普通 MCP 和插件提供的 MCP 工具可延迟，`always_load` 或 `_meta["anthropic/alwaysLoad"]` 可常驻。插件前端能力不是模型工具。仅普通合成 MCP 实测。 |
| 自定义工具 | 需核对注册时是否允许延迟；桌面 Web 搜索桥对 `search_web` 单独选择加入，不能推断所有自定义工具都能搜。 |
| 百工 | 对外 MCP 工具由调用宿主决定如何披露。受限 Worker 有独立内存设置和白名单，不能继承主会话实验结论或扩大权限。 |
| 搜索与审批 | `LocalToolSearch` 词面检索，`DeferredToolCall` 还原真实目标。知道名字时并不强制先搜；搜索不是授权边界。必须继续执行目标校验、Hooks 和审批。 |
| 显示 | 成功命中时 RPC 正文为空，名单在 `details.matches`。按 `ConversationMessages.tsx:478` 的通用回退，可能呈现“无输出”；未做界面复现。 |

源码定位：上游 `packages/coding-agent/src/` 下 `core/tool-search/{exposure,search,control-tools,deferred-call}.ts`、`core/agent-session.ts`、`step/{settings-manager,mcp}.ts`，另见 `packages/providers/src/model-capabilities.ts`、`docs/step-configuration.md`。桌面见 `Desktop/electron/{runtime.ts,desktop-web-search.mjs,worker-mcp.ts,worker-restricted.mjs}`、`Desktop/src/message-events.ts` 和 `patches/public-ed1d6c0/desktop-resident.patch`。

## 离线实测

隔离 profile，Ask 模式，真实 CLI RPC 或已绑定并就绪的 Resident，回环 OpenAI Completions 固定响应，真实 stdio MCP 合成目录。每个工具有三个输入字段。一个发票查询工具，其余是相似记录查询；0 个外部工具时改查 `cron_list`。脚本按白名单回应确认，校验目标执行事件、发票回执和结束消息。

每格为 `off → local` 的 HTTP 请求体 UTF-8 字节，不含响应。直调后答复共 2 次模型请求；精确搜索、调目标、答复共 3 次。这里比较两种固定策略，不是所有模型必然多一轮。

| MCP 数 | CLI 首次 | CLI 整单 | Resident 首次 | Resident 整单 |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 71622 → 72294 | 143433 → 218517 | 80986 → 81658 | 162161 → 246609 |
| 1 | 72186 → 72317 | 144609 → 219530 | 未测 | 未测 |
| 8 | 76092 → 72485 | 152421 → 220034 | 85456 → 81849 | 171149 → 248126 |
| 32 | 89528 → 73083 | 179293 → 221828 | 98892 → 82447 | 198021 → 249920 |
| 64 | 107448 → 73883 | 215133 → 224228 | 116812 → 83247 | 233861 → 252320 |
| 128 | 143344 → 75511 | 286925 → 229112 | 152708 → 84875 | 305653 → 257204 |

- 首次函数定义数 CLI `28+n → 27`，Resident `32+n → 31`，延迟工具名仍在上下文中。8 个时两路 `auto` 与 `local` 一致。Ask 下直调只请求目标确认；先搜再调还请求一次 `LocalToolSearch` 确认。RPC 次数不等于桌面弹窗数。
- 8 个时整单增长 44.4% / 45.0%，64 个仍增长 4.2% / 7.9%，128 个下降 20.1% / 15.9%。不能用 128 作为通用阈值，schema 长度、复用、任务轮数都会改变结果。
- 32 个时 CLI 精确选择、`invoice`、描述词 `billing` 都能找到并调用目标；`lookup` 返回 5 项，目标排第一。`发票`、`zznomatch` 零项。Resident 精确选择成功，`发票` 零项。命中正文 0 块，未命中 1 块。目录是英文，固定查询不衡量模型能否改写中文或自主选对工具。
- 两种策略单任务内 `[tools, messages[0]]` 摘要均稳定。这不是服务商缓存命中。未测真实 token、计费、缓存、延迟、模型自主召回或原生路径。

本机复测：探针与 `result-*.json` 在忽略目录 `Desktop/test-results/tool-search-audit/`，不是随仓库分发的 CI。保留同目录 `catalog.mjs`，从 `Desktop` 运行，先核对暂存包身份：

```powershell
node --import tsx test-results/tool-search-audit/probe.mjs cli:8:off cli:8:local resident:8:off resident:8:local resident:8:auto
node --import tsx test-results/tool-search-audit/probe.mjs cli:32:local:billing cli:32:local:发票:search cli:32:local:lookup:search
```

## 其他映射（静态核对）

| 能力 | 判断与证据 |
| --- | --- |
| 官方插件升级 | **优先验证旧档。** 上游 `step/plugins.ts:1068` 按标记内容补 `extension-creators`、刷新官方技能。`Desktop/electron/main.ts:8377` 按标记是否存在决定准备，Resident 补丁约 2907 行跳过准备。仅记 `steppage` 的旧档可能漏升级。分别验证新档、旧档、主动卸载和重复启动，不删标记强装。 |
| 重复防护 | 运行时有，桌面有恢复但未见三个开关。工具跨轮、推理跨轮、单轮默认分别开、关、开。见上游 `docs/step-configuration.md:209` 与桌面 `electron/guard-recovery.ts`。 |
| 原生 Google | 上游 `core/model-config.ts` 支持 `google-generative-ai`；桌面 `src/contracts.ts:167` 和 `electron/custom-providers.ts:18` 未开放。Gemini 兼容调用不等价。 |
| 对话撤回 | 上游 `docs/prompt-undo.md` 是 TUI 对话事务撤回、恢复草稿和图片、可选文件恢复。桌面 `electron/main.ts:5785` 文件回滚不等价。 |
| 压缩与多技能 | `src/compaction-settings.ts` 已有触发规则，未覆盖摘要预算和推理上限。上游 `core/agent-session.ts:4502` 有多技能展开，桌面普通输入、排队、Goal、重开及显示仍待验证。 |
| 搜索与通知 | 桌面自管 Web 搜索，`src/web-search.ts` 未覆盖 Firecrawl、Parallel、TinyFish。完成通知已有桌面选择，默认策略不必照搬 CLI。 |
| 隔离与编排 | 桌面补丁显式维持独立 MCP 租约，不把共享池当漏接。Resident 已接模型排队工厂。ACP 入向服务与出向子代理需分别验证，不能以百工受控服务代替。 |

## 下一步验收

1. 先区分搜索命中、无匹配、服务启动中、失败和拒绝，显示真实目标与审批对象。复测拒绝后无目标副作用，并覆盖流式、压缩、冷历史和重开。
2. 通过已有配置写入锁合并单字段，保留 MCP 表与别名，展示实际生效来源和时机。两种启动路径均验证切回 `off`，不改变 Worker 权限。
3. 真实模型试验另行约定供应商、模型、预算与停止条件。用相同目录对照无工具、单次、重复调用和跨工具任务，分冷暖缓存，记录输入与缓存 token、正确目标率、额外轮次、审批次数、耗时和费用，再决定是否扩大启用。
