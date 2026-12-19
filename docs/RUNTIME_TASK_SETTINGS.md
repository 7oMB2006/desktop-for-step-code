# DFSC 运行时生命周期与配置管理

2026-12-18 立项，基线 `5c82a61a`，分支 `feat/runtime-task-settings`。已生成 Windows 隔离免安装预览 r1，未提交或发布。

## 为什么立项

预览服务需要在回答结束后继续运行。用户同时需要知道哪些配置已保存、哪些已生效，以及下一次请求会使用哪份配置。不能用“回答结束”代替“可以销毁宿主”，也不能要求用户关闭全部服务才能操作无关功能。

验收主线：会话 A 启动预览，生成中保存供应商变更，回答结束后服务继续可访问；会话 B 仍能执行无依赖的操作。必须重启时说明原因、影响对象和可选动作。用户可等待或明确授权停止指定任务；阻塞解除后仅应用最新有效版本，保留会话、草稿与可用模型选择。失败能诊断、重试，不静默终止服务。

## 阶段 0：现状与证据

| 路径 | 已核对的行为 |
| --- | --- |
| `Desktop/electron/main.ts` 的 `saveProvider` / `deleteProvider` | 先保存到凭据库，设置全局 `providerSettingsPending`。这不表示运行时已经读取新配置。 |
| `canApplyProviders` / `performProviderSettings` | 粗筛检查全局操作、管理通道和所有 worker。通过后仍需 `guardIdle`；预检异常被 `catch { return; }` 吞掉，等待和状态不可验证没有区分。每秒轮询，部分 IPC 也会重试。 |
| `Desktop/electron/session-runtimes.ts` 的 `assertAllIdle` / `assertIdle` | 默认按停止宿主检查。即使没有生成，也会检查原生后台命令；非零与无法验证都不能放行。 |
| `performProviderSettings` / `refresh` | 投影配置，重启管理进程，替换相关会话宿主并恢复选择，重建草稿。部分失败会暂停 worker，不能简单跳过保护。 |
| `main.ts` 的 `clmAction` | 在检查目标会话之前拒绝全局 pending，错误与切换账号共用。读取 CLM 不走同一门禁。 |

Windows x64 的三层证据：

1. `Desktop/tests/background-command-runtime.test.ts` 使用同基线预览包的 Step Code bundle 独立副本、合成模型与动态回环端口，真实 RPC 测试通过。后台进程跨切换和分支存活；停止其宿主只结束对应进程。
2. `Desktop/tests/provider-background-lifecycle.test.ts` 提取当前主进程分支，复用实际空闲检查，替代 RPC、写盘、宿主刷新和通知。模拟已保存、生成结束、命令数为 1 时，粗筛通过但不投影，CLM 被拒；改为 0 后手动触发重试，投影和刷新各一次，随后发出 `/clm on`。这是旧行为特征测试，不是要求永久保留全局阻塞。解耦时改用目标行为断言。

3. `Desktop/scripts/verify-provider-lifecycle.mjs` 在 `win-1.1.0-preview.1-5c82a61a-r3` 打包版通过。后台 Electron 使用独立用户目录与本地模拟模型。A 通过真实工具启动回环 HTTP 服务，在回复尚未结束时保存供应商和模型名称；回复结束后命令计数为 1。新建 B，等 2.2 秒后服务仍可访问，配置未投影，B 的 CLM 开关通过 preload 调用收到全局错误。释放服务后不主动请求快照，先观察模型名称自动写入，再确认 B 会话 ID 不变、供应商名称已更新、CLM 开启成功。模拟端共两次模型请求。未操作日用进程，不能反推原现场具体端口是唯一原因。

上述是改动前记录。当前 `verify-provider-lifecycle.mjs` 与 `provider-background-lifecycle.test.ts` 已改为目标行为断言，不再拿旧包跑新断言。

### 固定版本与影响范围

- 证据针对包内 `e1f1f19b` 加 Desktop 补丁的运行时，不代表未打补丁的上游。`get_state` 按 sessionId 统计 `bash` 类型进程，不统计全部插件窗口。`get_available_models` 返回内存快照；真实 RPC 对照试验中，改写隔离 `models.json` 再启动 B，B 读到新模型名称，A 仍返回旧名称。仅更新文件不能保证现存宿主同步。未证明任何凭据热更新能力。
- `custom-providers.ts` 将模型名写入投影；供应商名由 `providerModelNames` 补充，不在投影中。只改供应商名称也能触发等待。可先评估展示字段独立刷新，但要比较实际派生的品牌兼容参数，不能仅按表单字段名决定重启。
- `main.ts` 的 pending 还参与能力变更、远程与 Web 入口、定时唤醒、语音配置、账号变更和冷启动判定。并非所有功能整体不可用。逐项区分读取、可能发请求的动作、会重启宿主的动作；不可全局删除检查。
- 下一步先在主进程记录结构化等待原因，区分“仍有后台命令”“状态不可验证”“应用失败”。命令数量只能归属到会话，不能展示虚构的任务明细。CLM 开关与整理分别检查；即使允许开关，也需保留应用中互斥、失败保护、会话身份和操作计数，验证与刷新竞争时不会误投递。

## 资源与配置边界

| 资源 | 所有者与需要核实的边界 |
| --- | --- |
| 后台 shell 命令 | Step Code 宿主。当前 `desktopBackgroundCommands` v1 只含数量；需核实稳定任务 ID、事件、日志与定向控制协议，不能按端口或 PID 猜归属。 |
| 子代理、排队消息、Goal、Cron | 各自保留运行、待处理、计划唤醒等语义。分别验证休眠、恢复、删除、归档与重启，不将计划任务当作普通进程。 |
| MCP、插件 WebUI、终端 | 分别确认服务管理者及引用关系。窗口关闭不代表服务退出，不接管外部进程。 |
| 远程绑定、外部任务、主窗口和 MiniChat | 所有权变化时重新核对操作目标，禁止旧窗口授权影响新宿主。 |

按变更分类做能力实验：显示名与目录新增、模型删除或能力修改、密钥与地址轮换、MCP 与运行时核心参数。分别验证仅展示更新、后续请求切换、局部刷新、必须重启四种路径。`set_model` 不证明能重载目录或凭据。尚未证实上游支持无重启更新；先查固定版本及补丁，不变更运行时版本。

配置记录至少区分已保存版本、各消费者生效版本、等待原因、应用中和失败。合并连续保存，拒绝过期完成事件。密钥与地址作为同一版本校验，避免旧密钥发往新地址；撤销凭据不得静默继续用于新请求。区分 CLM 查看、开关与可能调用模型的整理，分别验证依赖后再放宽限制。

## 后续交付与验收

1. **生命周期治理**：建立资源归属、宿主代次、可执行操作与结构化阻塞原因。覆盖并发启动、断连、状态未知、过期读数、切换、归档和退出。未知状态保守保护，不能伪装成空闲。
2. **后台任务管理器**：按项目、会话、执行定位任务，提供状态、端口、时长、资源占用、脱敏日志、停止和重启。确认后复核归属；不得重放未知命令、暴露密钥或误停同端口的新进程。能力不足时列出协议缺口，不作为完成验收。
3. **配置更新与联动**：按依赖范围应用，展示等待原因和处理入口，支持等待、指定停止、确认重启及失败恢复。验证多次保存、模型删除、在途请求、凭据轮换、无关会话隔离和部分失败。不得用取消全局检查代替依赖验证。
4. **联合验收**：本任务以 Windows 为主开发端，负责类型检查、协议测试、真实子进程、后台 Electron 和 Windows 原生验证。覆盖双会话、长期服务、CLM、远程、定时任务与插件共存。分别记录模拟模型、真实模型和打包证据；不自动发布或替换日用应用。macOS 只追不超，由 Mac 端专属 Agent 跟进适配、原生验收、PR 和发版，不阻塞 Windows 本地开发交付。正式发布仍按 `PLATFORM_HANDOFF.md` 和 `RELEASE.md` 对齐，不豁免仓库要求的 CI。

仅使用隔离测试数据与动态端口。主进程持有资源控制权，渲染进程只接收必要的脱敏字段。涉及上游改动、新权限或无法满足既定能力时，先列明替代方案和影响再决策。

## 分支实现与验证记录

- 生命周期：生成状态与后台命令数分别记录。命令数协议缺失、会话不符、清单与计数不符时不授权操作。任务控制使用会话、宿主、任务标识和当前 transport 复核，远程接管、Cron、Goal、后台代理或并发操作时保守拒绝。日志仅含白名单生命周期事件，不读取 Shell 文本与原始输出。
- 配置：比较实际投影和凭据。仅供应商展示名可即时更新；已启用供应商纯新增模型允许分批投影，记录新宿主版本和仍在提供服务的旧 transport 版本。模型属性修改等待安全刷新；撤销、删除已用模型、切换地址或密钥需要在写入凭据库前通过空闲检查。版本号仅在客户端本次运行内比较，冷启动按已保存配置重新投影。
- CLM：等待配置时允许其他空闲会话查看、切换并读回状态，整理仍受保护。宿主刷新后在模型就绪时恢复已记录的会话覆盖值。后台插件服务不等于后台命令；管理器分别列出受管 WebUI，只有原服务管理者可以重新启动受管实例，不能重放普通任务命令。
- Windows x64：真实 RPC 在隔离模拟模型和回环服务下验证了 CLI 和 resident Job 资源采样、双会话定向停止、缺失能力时拒绝停止、CLI 宿主和 keeper 异常退出。默认 CLI 源码后台 Electron 验证了生成时修改展示名、拒绝换密钥、连续保存、A 预览存活、B 切换 CLM、拒绝整理、过时代次拒绝、端口/资源采样、停止后自动应用且保留 CLM。另一次后台 UI 验证了分批版本、草稿、焦点和深浅主题。均非真实账户、付费模型或新版安装包验收。

### 隔离复跑

固定 `e1f1f19b` 独立 checkout。在 `patches/public-e1f1f19/` 按顺序执行 `replay.mjs`、`replay-desktop-tasks.mjs`、`replay-task-resources.mjs`、`replay-cli-task-jobs.mjs`，每次均传入 `<checkout> --apply`。使用冻结依赖构建 checkout 后，从 `Desktop/` 运行 `node scripts/prepare-task-acceptance-runtime.mjs <r3载体绝对路径> <checkout绝对路径> --cli-jobs`。该脚本拒绝覆盖，复验可另传唯一输出名。候选树 `d627c7b30f7d282891e01b831fd2134092c760fa`；不更改默认 v018 pin。

`corepack pnpm typecheck`、`corepack pnpm build` 后，运行 `node scripts/verify-provider-lifecycle.mjs --cli-jobs`（默认新候选目录 `test-results/acceptance-cli-task-jobs`）。使用 `scripts/ci-protocol.mjs` 的逐文件工具保留 TAP；完整协议需要核对每个失败文件的独立复测和执行时的 runtime，不能把跳过算作通过。

### 2026-12-18 验收明细

- Windows x64 `corepack pnpm typecheck`、`corepack pnpm build` 通过。根目录 `scripts/ci-protocol.mjs` 首轮遇错中止，续跑剩余文件并按预览线修正夹具。按 `Desktop/test-results/` 下 `runtime-settings-native`、`runtime-settings-late`、`runtime-settings-validation`、`runtime-settings-recheck`、`runtime-settings-rest`、`protocol` 的优先顺序，每个文件只取一份 TAP，365 个文件合计 4052 通过、50 跳过、0 失败或取消。不是单轮全绿。预览树校验使用 `DFSC_TEST_TASK_OVERLAY=1`。
- `runtime-settings-native/summary.json` 独立复跑 12 个文件、292 项通过、零跳过，已包含在上述合计中。除 CLI Job 和 Cron 运行时路径之外，`DFSC_TEST_BACKGROUND_COMMAND_ENTRY` 取最终候选的 `step/dist/bundle/step.js`，`DFSC_CRON_CANDIDATE_SOURCE` 取对应独立 Step-Code 源码根目录。只复制 bundle 而没有 Job 时，真实 RPC 可以读取生命周期记录，但拒绝停止；不再按旧实验层的能力授权。
- `scripts/verify-custom-providers.mjs` 在本地 HTTP 夹具上通过一次完整回归，包括三种请求协议、窄屏焦点、移除模型、选择替代模型、原草稿只发送一次和再次启动。此轮使用补充 CLM 恢复及窗口代次复核前的构建；之后在协议测试验证替代模型就绪才恢复 CLM，并在新构建另测双会话、应用失败与托管服务。纯新增模型时，新 B 实际列出并选中 `fixture-added`，A 的原宿主版本和后台命令保留。
- `tests/background-task-resources-rpc.test.ts` 须另外设置 `DFSC_TEST_TASK_RESOURCES_RUNTIME` 为候选 runtime 绝对路径；`DFSC_TEST_TASK_RESOURCES_CLI=1` 走 CLI，否则走 resident。未设候选时跳过，不能代替真实子进程测试。两种模式均实测 A 停止后由另一个 HTTP 服务复用 A 的回环端口；重发旧停止请求被拒，新服务响应正常，B 仍存活。`node --test tests/windows-task-resources.test.mjs` 另验证进程创建时间、Job 成员身份、退出竞争与无关监听端口排除。
- `scripts/verify-runtime-tasks-ui.mjs`、`scripts/verify-managed-runtime-tasks-ui.mjs` 使用后台 Electron；受管 WebUI 在供应商配置应用前后任务 ID、端口与健康检查 PID 不变，旧确认不会影响新代次，可显式重启和停止。`verify-provider-lifecycle.mjs --cli-jobs` 另验证损坏隔离投影后应用失败，修复隔离文件后点击管理器重试，原会话 ID 和 CLM 保留，没有额外模型请求。重试不负责修复任意损坏文件。
- Windows `verify-provider-lifecycle.mjs --cli-jobs` 在 A 的 HTTP 服务运行且配置等待时创建原生会话级临时 Cron，确认旧停止请求、凭据轮换均被拒绝，B 的 CLM 可关闭并重新开启，任务修订号与服务保持不变。按任务修订号删除测试计划后，仍待服务退出才自动应用。此计划在触发前已删除。另将 `DFSC_CRON_OWNER_RUNTIME` 指向同一 CLI Job 候选，独立运行 `node --import tsx --test tests/cron-owner-runtime.test.ts` 通过：借助隔离时钟和本地模型，错误恢复批准被拒，正确批准只投递一次，B 不收到 A 的消息，未受信任项目不能恢复持久任务。
- 同一后台 Electron 流程另有配置对照：后台命令存活时，网络设置变更被拒绝且读回原值；禁用的回环 MCP 条目可以保存和读回，宿主及模型投影不变。临时 Cron 存在时拒绝删除该 MCP 条目，撤去计划后可删除。未实际启动 MCP 服务，不推断现有宿主会热加载 MCP 变更。
- 双端点轮换：生成时拒绝同时换地址和密钥；空闲后对同一变更注入投影故障并从管理器重试。恢复前后未主动发送时，原端点仍仅收到最初两次请求，新端点没有请求。B 在原会话主动发送验证消息后，仅新端点收到一次请求，授权头匹配新合成凭据，回答正常返回。仅验证隔离 HTTP 夹具，不是外部供应商轮换实测。
- 远程接管、外部任务、Goal、排队和旁路提问的并发保护有本地协议及模拟状态验证，未连接真实远端账号或生产定时任务。日志限生命周期，不含原始终端输出。任意 shell 没有可信启动规格，不开放命令重放。MCP、终端和外部进程不按端口接管；本次没有给它们新增独立资源采样和操作协议。

### 远程联动与慢会话复核

- Windows x64 在 `Desktop/` 设置 `DESKTOP_WEB_REMOTE_HOST` 为 `test-results/acceptance-cli-task-jobs` 绝对路径、`DESKTOP_WEB_REMOTE_TASK_CANDIDATE=1`、`DESKTOP_VERIFY_OUTPUT` 为独立证据目录，执行 `node scripts/verify-web-remote-electron.mjs`，退出码 0。`test-results/web-remote-config-candidate/results.json` 标记 `cli-task-jobs-candidate`，渲染错误为 0；`provider-joint-result.json` 记录联合断言。候选模式核对补丁链、bundle 和 Windows helper；默认基线仍独立校验。
- 真实后台 Electron、临时用户目录、动态回环 TLS 和本地模拟模型。模拟浏览器远程回复尚在输出时，另一家自定义供应商改展示名立即生效，替换密钥被拒，配对设备集合不变，授权目录仍可读取。完整流程包括模拟 Android 配对、模型选择、Cron、撤权、停止监听和重启。未验证同一远程供应商在途轮换、真实手机、局域网、系统信任或安装包。未放宽等待投影时的远程请求权限。
- 远程验收后补充任务列表汇总复核。`tests/runtime-tasks.test.ts` 令另一会话延迟返回，确认换宿主时丢弃旧结果、修订变化时显示未知并移除旧任务、远程接管时收回动作。单独运行 6 项通过，不重复计入上面的分批统计。

### Windows 隔离预览 r1

- `Desktop/release/runtime-task-settings-r1`（主仓库 D 盘输出目录）下 `receipt.json` 记录包身份。`package/win-unpacked/DFSC Runtime Tasks Preview.exe` 为未签名目录版，需保留同目录文件。运行时整树 SHA256 `945a505c578b3f473ba69a10af2ad9331d1cf6f2eddecfbc8fcbca5ea4bcddfa`，与源码验收候选一致。包内主进程与 `dist/main.cjs` 一致，无 `app-update.yml`。
- 仅标记为独立任务预览且有对应 Windows 运行时的包可在交互启动时创建 `%APPDATA%\DFSC Runtime Tasks Preview Data`，不复制日用会话和凭据。自动化使用独立临时目录，交互启动路径仅做启动逻辑测试。未修改日用快捷方式，未运行安装程序。
- 设置 `DESKTOP_VERIFY_EXE` 为此 EXE 绝对路径，从工作树 `Desktop/` 分别执行 `node scripts/verify-profile-lifecycle.mjs`、`node scripts/verify-provider-lifecycle.mjs`、`node scripts/verify-runtime-tasks-ui.mjs` 和 `node scripts/verify-managed-runtime-tasks-ui.mjs`。后台验收使用本地合成凭据、回环端点和测试插件，不是外部模型、真实用户数据、安装升级或远程设备验证。

### Windows 日用候选 1.1.0-preview.2

在干净提交的 `Desktop/` 运行 `corepack pnpm build`，再运行 `node scripts/package-windows-task-candidate.mjs <已验收的完整运行时目录> <新的输出目录>`，两个路径均为绝对路径。输入是上方 `test-results/acceptance-cli-task-jobs/runtime` 对应的冻结整树，不是独立预览的应用壳。脚本仅接受该摘要，重建目录包并记录 `receipt.json`；其他运行时须先单独复核，不能直接替换摘要。

沿用 Preview.1 的应用身份和内置 Step Code 标识，在打包阶段写入 Windows 专属校验值，不写入跨平台源码包元数据。日用候选读取正常用户目录，自动化必须通过后台验收入口指定独立资料。默认 `pnpm package` 的 v018 路径不代表该候选；此目录包不证明安装升级，不能直接作为公开安装器。

### Mac 端 Agent 交接参考（非 Windows 阻塞项）

仅在已授权的独立 macOS arm64 环境执行，固定版本只重放前两层，安装冻结依赖，先在 `Desktop/` 完成类型检查和源码构建，再依次运行：

```sh
node scripts/verify-macos-task-candidate.mjs "$CHECKOUT"
node scripts/package-public-image-evaluation.mjs "$CHECKOUT" "$V018_RUNTIME" "$NEW_OUTPUT" --desktop-tasks
node scripts/verify-provider-lifecycle.mjs --mac-stage "$NEW_OUTPUT/build-app"
```

三个输入均为绝对路径，载体是该平台 v018 的 `Contents/Resources/runtime`，输出目录必须不存在且位于输入与仓库之外。该选项在 Mac 只生成独立 CLI 验收目录，不构建或启用 resident 应用。暂存步骤会重建 bundle；`--mac-stage` 在启动 Electron 前用暂存 Node 和暂存 bundle 的独立副本复跑 RPC，前后核对 Node 与 bundle 摘要，避免只验到先前的构建。

Windows 上脚本语法检查通过。设置 `DFSC_TEST_BACKGROUND_COMMAND_ENTRY` 为最终候选入口后，`node --import tsx --test tests/background-task-macos-rpc.test.ts tests/background-task-rpc.test.ts` 在 Windows 无可信 Job 环境下 2 项通过。前者由两个实际子进程分别等待独立退出标记，验证 A 自行退出后记录为 `exited` 而非 `stopped`，旧请求被拒，B 原任务仍存活；后者保留 Windows 宿主退出回收检查。这是单独的复测，不计入之前的分批统计。

尚未在 Mac 上执行。POSIX 当前应拒绝停止，由夹具发退出标记；这不等于通过原生进程组停止、重启或资源归属验收。未授权开启 SSH、远端 CI 或替换日用实例。
