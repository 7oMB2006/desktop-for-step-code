# 百工实施与验证记录

对应 [DFSC Workers RFC](DFSC_WORKERS_RFC.md)。Windows x64，基线 `ee2fa8b3`。
这是开发分支验证记录，不是已发布支持清单。下文按实施时间追加，旧构建的结论只对应当时的版本。

## 当前兼容矩阵（Windows e11）

| 入口 | 已核验的路径 | 边界 |
| --- | --- | --- |
| ACP 1，SDK 2.15.0 | 包内 stdio，文本多轮、读取与搜索通知、取消与续接 | 模拟执行器；不等于 Orca 实机 |
| MCP SDK、CLI | 包内客户端，发现、越权拒绝、重放、跨入口查询、返工与验收 | 模拟执行器，非真实工程 |
| [CLI 真实试运行](#e11-真实试运行) | e11 目录包、Step Plan、Step 5，源码探索、隔离验证、本机审批修复及验收 | 专用源码快照和历史故障仓库；不覆盖 ACP/MCP 真实推理或托管 CI |
| Codex app-server 0.177.4 | 本机独立进程通过 MCP 调用包内客户端 | 显式调工具，无 Codex 模型推理，未改日用配置 |
| Step Code v018 | 包内受限 SDK，Explorer 搜索、Validator 目录限制、取消与续接 | 本机模拟模型，不证明真实模型选工具的能力或费用 |
| Windows x64 目录包 | 未配对后台请求、无账号拒绝配对、重开并关闭 | 非安装器，未验证真实登录后的后台启动 |
| Claude Code、Orca、Hermes、OpenClaw | 仅有配置预设 | 未验证各自客户端；未启用私有版本 |
| macOS | 待对应维护者原生验证 | 不从 Windows 推断 |

实际接入前请核对[操作说明](DFSC_WORKERS.md)和本页末尾对应构建的摘要。

## A：兼容与威胁边界

| 场景 | 必须成立 | 当前证据 |
| --- | --- | --- |
| 旧客户端连接 | `dfsc-external-v1` 方法、身份隔离、一任务一轮不变 | `external-connector-tasks.test.ts` 独立固定协议名和九个方法，不从被测实现推导预期 |
| 请求自行声明身份、授权或额外工具 | 新协议拒绝未知字段、旧协议名和控制命令 | `worker-protocol.test.ts`；解析器不能替代传输认证或执行授权 |
| 调用方指定项目及不同 cwd、相对路径或隐式工作空间 | 不猜测、不回退 | 语法层拒绝；仍需目录身份、授权交集和文件访问实测 |
| 未获准或已结束的请求试图取消其他轮次 | 连接代次隔离，只有准入请求可映射到精确原生 turn | `worker-dispatch.test.ts` 使用模拟中断；尚未证明跨进程调用 |
| 取消超时、并发取消、移交和撤权 | 不重试通用 abort，不凭停止返回释放会话 | 模拟中断与竞态测试；进程退出与残留检查留给宿主验收 |
| 本机进程冒充调用方或服务端 | 配对与端点身份都要验证，显示名和路径均不能授权 | `worker-transport.test.ts` 实测 Windows 命名管道和双向 TLS，尚未接入桌面配对及密钥持久化；不对同一账户下能读取全部私有数据的恶意进程承诺隔离 |
| 工具、环境、插件或链接越过只读边界 | 无法证明受限执行时拒绝启动 | 待真实文件、目录替换、外部引用与旁路工具负向测试 |

### 本地复现

在 `Desktop/` 下执行；原生验收使用 `5309624e5deff3d8fee031f0853fe7e07bc68801`
及 v018 Windows 补丁、Node 24.16.0。仅使用测试 profile 和本机模拟模型。

```powershell
corepack pnpm exec tsx --test --test-concurrency=1 tests/external-connector-*.test.ts tests/task-workspaces.test.ts
corepack pnpm exec tsx --test --test-concurrency=1 tests/external-connector-*.test.ts tests/worker-*.test.ts
corepack pnpm typecheck
corepack pnpm build
node scripts/verify-external-connectors.mjs
$env:DESKTOP_ACCEPTANCE_MODE = 'background'
node scripts/verify-external-connectors-electron.mjs
```

- 基线委托及工作树测试通过。加入新协议与精确取消后，第二组通过 97/97，
  其中 7 项为新增测试。类型检查及生产构建通过；浏览器接入面板通过 20 组。
- 既有 Electron 脚本改用共用后台启动器，隐藏窗口下只验证剪贴板替身，不能据此
  声称系统剪贴板验收通过。模型请求中 Step 在真实用户消息之后追加了
  `<system-reminder>`；修正模拟模型的输入选择，保留派送次数断言。
- 后台 Electron 在不同冷会话两次出现 `connector:submission-unconfirmed`，中间一次完整通过。
  未证明两次失败来自同一根因。提交意图落盘前增加有界工具准备检查，保留入队前的身份、
  权限及就绪复核；模拟启动失败、撤权和 RPC 替换均不落提交意图、不入队。
  不将不确定回执当成未执行，不以更换请求键重发来消除失败。
- 加入准备检查后，委托、工作树与百工的合并回归通过 122/122；隐藏 Electron 通过 18 组。
  证据：`Desktop/test-results/workers-v1-ready/verification.json`。实际 Python companion、
  原生 Step Code 和模拟模型，非真实 Hermes Gateway 或 Step 账号。未证明长期无间歇故障。

## B：已验证的独立组件

- `worker-projects.test.ts` 在临时目录验证精确授权、拒绝联接点、同名替换、歧义别名、
  子目录与撤权；只证明目录准入，不是工具沙箱。
- Windows 管道双客户端测试验证了两份不同身份的路由、拒绝伪造参数、未配对证书、
  错误宿主证书、撤权后现有连接关闭及禁止重连。使用临时身份和测试处理器，不启动常驻监听。
- `worker-acp.test.ts` 使用模拟宿主验证文本多轮、迟到输出、取消与交付不明时冻结；
  不等于独立 ACP 客户端、无窗口启动或真实模型验收。

### Windows 本机进程验证

在 `Desktop/` 执行。先构建 `dist/dfsc.cjs`；受限 SDK 验证需要同一基线的
`runtime/` 和两个新的暂存文件。首次按增量方式验证，后续完整运行 `scripts/stage-runtime.mjs`
（Node 24.16.0，固定上游提交），重新构建受限入口、读取助手和运行时清单；未验证安装包。

```powershell
corepack pnpm exec tsx --test --test-concurrency=1 tests/external-connector-*.test.ts tests/worker-*.test.ts tests/task-workspaces.test.ts
corepack pnpm exec tsx scripts/verify-worker-acp.ts
corepack pnpm exec tsx scripts/verify-worker-read.ts
corepack pnpm exec tsx scripts/verify-worker-runtime.ts
```

- 合并回归 129/129；新增账本测试覆盖回执丢失、相同输入去重、冲突拒绝、运行时重启冻结、
  旧轮取消和验收、撤权及写入失败。账本仅存任务索引，进程重启后不会推测旧答案。
- 独立 Node stdio 进程经过 Windows 管道及双向证书，使用真实任务账本与模拟执行器，
  自编 ACP 客户端跑通初始化、建会话、三轮流式文本、中途取消、跨身份拒绝及正常退出。
- C 入口组件：Step Code 锁定的 MCP SDK 1.27.1 客户端通过测试传输驱动实际 stdio 进程，
  完成工具发现、派工和重复请求；独立 `run --json` 进程核对回答，MCP 继续返工并验收。
  仅证明这些入口共用协议与测试任务宿主，不代表已接入 Codex、Orca 或 Hermes。
- NTFS 临时目录实测同一文件句柄读取和目录枚举；拒绝路径穿越、联接点、硬链接、
  ADS、设备名、超限、根目录替换和返回前撤权。尚需并发换路径、映射盘及卷边界回归。
- 真实暂存 Node 和 Step SDK，独立临时 home，模拟本机模型五次请求。核对只暴露读取和
  列目录两个工具，模型读到指定文件，请求 `run_command` 得到工具不可用，未混入测试植入的
  `AGENTS.md`、`SYSTEM.md`、`APPEND_SYSTEM.md`，第二轮取消、第三轮续接成功。
  此次未连接 Electron 配对、真实模型服务、后台冷启动或日用配置，不能据此开放无人值守。
- `verify-worker-runtime.ts` 后续串联进程内 ACP 适配器、双向认证管道、任务账本与上述
  SDK 子进程。确认会话创建不启动模型；读文件开始及完成事件关联同一 ID，无路径或工具原文；
  取消及续接仍通过。补入工具事件后复跑 20/20 百工测试、生产构建、类型检查和独立
  ACP/MCP/CLI 进程脚本均通过。三入口独立进程脚本仍使用模拟执行器。

### B：Electron 所有权与授权

`node scripts/verify-workers-electron.mjs` 使用隔离 profile、后台验收启动器和仅本机的模拟模型。
证据 `Desktop/test-results/workers-electron/verification.json`：9 组通过，7 次模拟模型请求。

- 首次 Electron 实测发现直接信任自签客户端叶证书报 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`。
  改为每个身份单独生成临时签发者，只保留证书链及叶密钥；保留双向 TLS 和叶指纹校验。
  Electron `safeStorage` 保护宿主记录，Windows 当前用户 DPAPI 保护独立 stdio 客户端材料。
  同账户可读用户私有数据的进程不在隔离承诺内。
- 主窗口 preload 验证默认关闭、拒绝未登记目录和额外写权限，配对与发现不请求模型；
  真实 CLI 经主进程、受限 Step SDK、原生文件助手，收到工具进度与回答。重启后相同请求
  不重投；轮换、撤权及禁用拒绝旧连接。摘除项目后拒绝该项目旧结果和重放，另一项目保留。
- 主动退出后拒绝后台启动。仅在临时 profile 恢复退出前的加密配置以模拟未主动退出，
  验证零窗口运行、额外同类启动退出、并发相同提交只执行一次、独立 ACP stdio 两轮及
  工具进度、常规桌面启动附加到相同 PID 且原结果仍可用。后台进程由验收器启动，
  尚未验证安装包路径自动启动、真实系统关机、长时间空闲和升级中断。
- 增加等待原生文件助手关闭、释放中保留进程名额、过期续接在写意图前拒绝。百工及
  AuthVault 测试 29/29；原有 v1 后台验收 18 组通过，证据
  `Desktop/test-results/external-connectors-electron/verification.json`。
- 该轮限制：直接目录的受限读取模式，运行会话仅内存，旧账本 500 轮后拒绝新任务。
  后续持久化变化见下文。零窗口测试不证明真实账户可用，
  不表示已经开放无人值守；用户界面、独立第三方品牌客户端和真实计费路径均未验证。

### B/C/E：升级保护、分轮结果和释放

- `corepack pnpm exec tsx --test --test-concurrency=1 tests/worker-*.test.ts tests/auth-vault.test.ts`
  在接入独立 SQLite 账本后 31/31。`worker-journal.test.ts` 临时目录连续执行 600 轮模拟任务，
  验证第一轮流过期后仍能取回、重启后不重投、跨身份拒绝、解密失败不猜答案。
  升级准备期间拒绝旧连接及后台启动，模拟安装失败恢复后同连接重新发现成功；
  未执行真实安装器。此组使用测试加密替身，Windows Electron 另测 `safeStorage`。
- `tasks.sqlite` 使用逐轮增量写入，摘要独立加密，最多 16000 个 UTF-16 单元。只保留近期流，
  不等于恢复 SDK 会话。当前安全阈值为 20000 轮、32768 个 SQLite 页，准入预留结果空间；
  未实现去重窗口到期、长期轮转和容量上限实测，不自动清除历史。旧 v1 不迁移。
- 加入 `dispose` 后，任务与协议测试 9/9，类型检查、生产构建及独立 ACP/MCP/CLI 脚本通过。
  MCP SDK 在模拟执行器上核对返工前的指定轮结果、验收和回收待批。中断释放后重启标为未知，
  同轮重复确认幂等。`retain` / `recycle` 只记录申请，不代表已经批准、恢复或删除。
- `node scripts/verify-workers-electron.mjs` 复跑 10 组通过，证据
  `Desktop/test-results/workers-electron/verification.json`。模拟模型 7 次请求，真实 CLI、
  Electron、Step SDK 和文件助手；拒绝未验收回收，归档等候运行时释放，不代验收，
  重启后重放返回原引用，按轮取得加密摘要，未多发模型请求。

### D：Windows 接入管理

- 「远程访问 → 接入渠道 → 外部 Agent」进入本机委托 v1。Windows 主窗口通过左下角
  榫卯图标或「设置 → 天工·百工」直达百工。预设仅建议协议和显示名称；不验证应用品牌、不写第三方配置。
  配对绑定当前主进程、账号和计费渠道，前端只能拿到不含密钥的启动参数和描述符路径。
- `node scripts/verify-workers-electron.mjs` 后台隔离验收 11 组通过。真实主窗口控件选择
  Codex 预设再切自定义，填写名称、只读项目与别名，Escape 撤回并恢复焦点，确认配对；
  拒绝过期账号绑定。展开 CLI JSON 核对启动参数，真实管道发现不调用模型，独立 CLI 通过
  该连接执行。共 7 次模拟请求，无真实账号。轮换、撤销和关闭通过主窗口桥测试，尚未逐项点击。
- `Desktop/test-results/workers-electron/` 下 `verification.json`、`pair-{light,dark}-{720,1280}.png`
  与 `connection.png`。中文、两种主题、两档视口，720px 减少动效，检查选择器、名称和别名
  的完整焦点边界；非物理键鼠或真实系统剪贴板验收。英文及更窄面板仍需覆盖。
- 类型检查、生产构建、百工与 AuthVault 32/32、原有 `verify-external-connectors.mjs`
  浏览器 20 组通过。尚未验证第三方客户端、安装后入口及真实计费。任务来源筛选、活动摘要、
  接管交还等不在本组覆盖范围内。

### D：侧栏与按轮核对（2026-12-19，Windows）

- `node scripts/verify-workers-electron.mjs` 隐藏 Electron 12 组通过，11 次模拟请求。
  同时挂起四个真实 Step SDK 轮次，观察 0/1/3/4+ 活动，日常最多三行，关闭和恢复摘要；
  外部与全部视图核对六个唯一任务，按 ID 查找，打开详情并停止一个，另三个继续运行。
  删除测试项目后详情关闭，旧结果和重放被拒绝，另一项目仍可用。未使用真实账户。
- 宿主从模型响应读取用量，区分缺失、部分回报和完整回报。模拟服务两次分别返回
  20 输入和 5 输出，CLI 与详情核对合计 40/10；独立 CLI 验证重启后证据未变。
  数字只用于固定夹具，不代表 Step 实测费用。未把工具状态当作代码变更或测试通过。
- 首两次 `page.screenshot` 在隐藏详情超时，切换至原生隐藏抓图后首次得到旧帧。
  `activity.png` 已目检，四项显示三行；详情有 DOM 断言但该轮不计视觉通过。
  尚需覆盖标签、归档入口、接管和交还、真实多账号切换。

### C/D：临时空间、标签与断开语义

- `verify-workers-electron.mjs` 复跑 13 组通过，13 次模拟请求。独立临时授权不列项目，
  项目连接不隐式取得临时空间，原生助手在空目录读取 `note.txt` 失败，未继承当前项目。
  最初 CLI 在收到回执后关闭会误取消建目录中的任务；修复后由任务自身信号控制停止，
  `worker-tasks.test.ts` 另测建目录时主动停止。临时目录只创建与核验，未授权删除。
- 详情等待两个绘制帧后原生截图已目检显示弹窗。真实控件设置本机标签后，索引可见，
  外部 `result` 不含标签。按标签和关键词组合、返工继承标签另有单测。归档页已接入，
  不参加日常归档批量删除，尚未做 UI 操作验收。

### C/D/E：显式工作树与只读模板

- 后台 Electron 14 组后扩至 15 组通过（模拟模型 15 次）。在夹具 Git 仓库用不同的提交内容和
  未暂存内容验证只读独立工作树读取提交基线，源分支及未暂存文件不变，重复请求不重建。
  连接需逐项目批准创建分支和工作树，普通只读授权被拒。不是用户仓库的写入试运行。
- 独立 CLI 提议模板，未获批不能调用，同键改内容被拒；主窗口批准后模拟服务核实职责文本，
  重启重放返回同一批准结果和任务，凭据轮换后老模板不继承。按连接限制八项，模板不能请求工具、
  另一个模型或项目权限。`verify-worker-acp.ts` 独立 ACP / MCP SDK 与 CLI 模拟执行器通过。
- 隔离创建预检和写入前意图区分计数。`worker-projects.test.ts` 5/5，含八次预检失败后仍可派工、
  八次写入结果不明后重启仍限额。`worker-tasks.test.ts` 11/11，含撤权等待准备阶段和模拟时间下
  `wait` 续期、45 秒超时、释放失败保护。尚未做真实进程强退和租约压力测试。
- 旧入口冷工具等待移出全局串行队列，重新入队复核同一宿主和请求。`external-connector-tasks`
  与当时 `worker-tasks` 共 78/78，含另一连接可查审批及停止。后续整体验收单列。

### D/E：本机接管、保留和回收（Windows，2026-12-19）

- `node scripts/verify-workers-electron.mjs` 在接管阶段通过 16 组（17 次模拟模型请求），
  加入处置审批后通过 18 组（18 次模拟请求）。真实 Electron、受限 Step SDK、独立 CLI 和
  临时 Git 仓库，未使用真实账户。`Desktop/test-results/workers-electron/verification.json`。
- 在主窗口接管后私有追问、确认交接摘要；独立 CLI 持旧轮次被拒，新代次进入新的 SDK。
  模拟服务核对请求不含私有问答、先前公开回答和文件工具原文。接管不是工程文件快照，
  交还后同一目录内的新文件仍可能被读取。
- 主窗口批准保留独立工作树任务后，续接重新验证绑定、分支和基线；仅用上一轮公开回答
  建立新上下文，不宣称完整恢复 SDK 历史。接管交还另走人工摘要。直接目录的 Git 基线
  无法验证时拒绝长期复用。未测全部 Git 布局及真实进程强退。
- 回收只处理本轮已验收、释放确认的公开回答，需要本机批准，SQLite 单条条件更新同时
  记录决定并置空内容。不是磁盘安全擦除，不删除私有历史、SDK 目录、工作树或外部项目。
  重试仍取原回执。另用模拟执行器重开 SQLite 核对保留、去重和内容不可用。
- 加入请求预算后，`worker-journal` 与 `worker-tasks` 共 17/17。并发上限全局 8、连接 6、
  连接内模板 4；滚动一小时按请求预留 32，三层分别 1024、512、256。私有追问共用预算。
  采用模拟时间及未结算预留验证重启与过期，不是费用或 Token 硬限额，也不是连续运行一小时。
  这些是开发阶段防护值，未通过真实负载校准。

### F：分发前互操作（2026-12-19）

接入和故障恢复见 [Windows 本机接入试验](DFSC_WORKERS.md)。基线加本地未提交改动，
`electron-builder` 26.0.12 生成 `workers-20261219-e01/win-unpacked`，Electron 44.4.5 x64，
包内 Node 24.16.0。通过环境变量 `DFSC_VERIFY_WORKER_PACKAGE` 指定该 `win-unpacked`
绝对路径后运行 `corepack pnpm exec tsx scripts/verify-worker-acp.ts`。六项 SHA-256 核对通过：
启动脚本、DPAPI 助手、Node、运行时清单、受限入口、只读助手。启动脚本摘要
`a1020d3825ee0b71d1826011624bf7808af870c36ee5b4fba8facf0c1f5e0b80`。

| 场景 | 结果 | 未覆盖 |
| --- | --- | --- |
| 自编 ACP 1 客户端，包内 stdio | 初始化、三轮、取消、跨身份拒绝、退出通过 | 模拟执行器，不是 Orca |
| MCP SDK 1.27.1 和 CLI，包内 stdio | 发现、提交、重放、跨入口查询、返工、验收通过 | 模拟执行器，不是 Codex 或 Hermes |
| Codex、Orca、Hermes、OpenClaw | 仅提供候选配置 | 各自版本、独立实机接入、真实账户及费用均未验 |
| Windows 桌面 | 源码构建，隐藏 Electron + 真实 SDK + 本机模拟模型 | 未运行安装器，未验证包内桌面冷启；未切换日用 |
| macOS | 待原生维护者核验 | Windows 管道和 DPAPI 不是 macOS 支持 |

加入预算和任务资源清单后，类型检查、生产构建及 v1、AuthVault、工作树和百工合并测试
158/158 通过。首次重跑桌面在隐藏窗口活动区 `page.screenshot` 超时，不能计为完整通过。
统一改为等待绘制并调用 `capturePage`（保持隐藏），复跑 18/18 组通过，18 次模拟模型请求。
实测详情的外部目录保护、加密回答大小、进程释放和内容回收状态。清单按当前任务提供，
不等于已整合其他工作树中的设备存储页；没有按文件名扫描或删除工程产物。

`e01` **早于**后续宿主持久计费渠道复核及保留实例热续接复核，不作日用候选。
后续源代码定向回归验证同一账号改渠道后禁止发现和轮换、同一提交切换分支会改变基线。
尚需第三方客户端、真实额度与写入试运行授权；未验证无授权目录按需申请、跨账号真机、
真实断电、容量耗尽后的长期轮转及完整存储页联动。

### C/D：按需目录授权（Windows，2026-12-19）

- `verify-workers-electron.mjs` 20/20 组通过，20 次模拟请求，零真实账户。主窗口默认不允许
  申请，显式开启后核对未登记的临时目录并批准一轮，不加入日常项目。独立 CLI 验证审批前
  不可派工、同键冲突、重启后授权可发现、轮换后不继承；另一条仅允许申请的连接完成原生
  文件读取、回执重放、第二次派工拒绝、撤销后拒读旧结果，原文件未删除。
- 后续收紧断连时的审批凭据失效和监听器身份。`tests/worker-*.test.ts` 42/42，含真实 Windows
  管道和模拟账户下的目录替换、重复审批、断开、撤销，模拟执行器下的一轮、会话与长期范围
  并发准入及账本重开。类型检查通过。`verify-worker-acp.ts` 的独立 MCP SDK 客户端核对
  未启用时工具不出现；启用时通过 stdio 到达真实 WorkerHost，重复申请不授权、不调用模型。
- 尚未验证真实第三方客户端、真实工程授权和托管 CI。`e01` 未包含按需申请。
- `verify-workers-electron.mjs` 加入 Windows `runtime` 组，仍执行隐藏窗口契约；依赖 DPAPI、
  Windows 命名管道与 NTFS 文件助手，未计入 macOS 原生覆盖。`node --test --test-concurrency=1
  scripts/ci-*.test.mjs scripts/windows-ci-summary.test.mjs` 在 Windows 本机通过 72 项，跳过 1 项
  macOS 进程测试。重新构建，断连修正和隐藏启动参数下的桌面复跑 20/20 组通过。

### E：账本容量与重试窗口

- `tests/worker-*.test.ts` 43/43，类型检查通过。真实临时 SQLite 数据库用测试表逼近页数上限，
  新键拒绝、已准入重复键仍返回原回执。释放测试表页后，不缩减文件也可再次准入。每个在途
  名额预留 512 KiB，含本机私聊。此测试没有填满物理磁盘，不覆盖磁盘写入故障。
- 回收本轮回答后保留七天重试窗口，模拟时间验证到期前一毫秒、变更标签、到期后重开账本，
  相同内容返回 `worker:expired`，同键异参仍拒绝，不重投。未删除最小去重索引；目前达到
  20000 轮仍暂停准入，没有将窗口到期等同于无限期可滚动运行。两项改动晚于上述桌面复跑。

### B/E：宿主异常终止和失联（2026-12-19，Windows x64）

- `corepack pnpm exec tsx scripts/verify-worker-crash.ts` 创建临时配置，父进程运行回环模拟
  模型，仅结束由本脚本启动的 Node WorkerHost 子进程。按父 PID 和暂存 Node 可执行文件
  确认受限 SDK 进程，观察其在宿主强退后退出。不是结束日用 Electron、真实断电或系统重启。
- 首次强退试验观察到 16 ms，加入真实时钟租约试验后观察到 18 ms。重开真实 SQLite，
  同键仅取回原引用，拒绝续接、验收和回收。中断轮次持久标为 `unconfirmed`，释放为 `unknown`，
  保留 32 次请求预留。外部测试器观察到进程退出，不等于应用自身已拿到确认。
- 第二个任务只查 `status` 不续租，45115 ms 后观察到 `cancelled`、`hibernate`、`confirmed`，
  SDK PID 不再存活。两项共两次模拟请求，未使用真实账户。证据在
  `Desktop/test-results/workers-crash/verification.json`。主机配置加密使用测试替身，连接使用
  Windows DPAPI 和本机双向 TLS。未测试磁盘硬件故障、断电时文件系统损坏或多机时钟偏差。

### D/E：退出确认、隔离工作树与存储准入

- 增加按轮次记录实际退出后再次运行 `verify-worker-crash.ts`，SDK 退出 18 ms，租约
  试验 45324 ms，两次模拟请求。`verify-workers-electron.mjs` 20 组、20 次模拟请求，
  覆盖 `accept` 和随后的 `status` 均返回 `release: confirmed`。该轮早于工作树按钮。
- 后续移除由缓存回答推断进程存在的路径。`accept` 和 `dispose` 仅释放匹配轮次的运行器，
  不用空运行器引用确认退出；返回前核对轮次。重启后未确认仍为未知。待审批申请为空闲
  后台提供至少五分钟宽限；两分钟核对令牌过期不会变成授权。时间边界用模拟时钟验证。
- `tests/task-workspaces.test.ts` 在 Windows 临时真实 Git 工作树验证了基线、独有提交、
  新增包含该提交的分支、已跟踪和未跟踪改动、忽略文件、检查期间撤权、同路径替换。
  检查前后索引字节一致。只观察 Git 引用，不声称能识别其他进程持有的全部句柄。
- `corepack pnpm exec tsx --test --test-concurrency=1 tests/external-connector-*.test.ts tests/worker-*.test.ts tests/auth-vault.test.ts tests/task-workspaces.test.ts`
  共 168/168，`corepack pnpm typecheck` 通过。临时 SQLite 用占位 BLOB 验证模板和连接
  两级余量、私有内容计入、满额重试和其他连接不被同一模板阻塞；未写入真实账户。
  存储配额不包含工作树或 SDK 文件，不代表已完成跨所有者存储联动。

### D/F：Windows x64 第二次目录包（2026-12-19）

- `node scripts/verify-workers-electron.mjs` 隐藏 Electron 21 组通过，20 次模拟请求。
  通过桌面按钮观察到其他引用包含当前提交，检查未增加模型调用。证据
  `Desktop/test-results/workers-electron/verification.json`。这次桌面构建早于分连接存储配额。
- 加入配额后重新 `corepack pnpm build`，electron-builder 26.0.12 以 `publish: never`
  生成 `D:/DFSC Builds/workers-20261219-e02/win-unpacked`。`resources/app.asar` SHA-256：
  `b4cd5d1f5eafdadd2ae45bda0ddc014efc6b543d5d84f7eda2029f4a71e607db`。
- 将 `DFSC_VERIFY_WORKER_PACKAGE` 仅对以下命令设为该目录。`verify-worker-acp.ts`
  核对客户端、凭据助手、Node、清单、受限入口和读取助手六项 SHA-256。
  `dfsc.cjs` 为 `5be730c302639fb484b39bd0842becdd494093e24dd96549843a98d8e76e53ce`。
  包内 ACP 三轮（含取消）、MCP SDK 和 CLI 返工验收通过，执行器模拟。另用源码 WorkerHost
  收到按需目录申请，未调用模型。`verify-worker-runtime.ts` 使用包内 Node 和 Step SDK，
  五次回环模拟请求验证读取、拒绝命令、自动上下文隔离、取消和续接。
- `verify-worker-crash.ts` 使用源码 Node 宿主与包内 SDK、凭据助手。强退后观察 SDK 退出
  21 ms；重启仍保护释放未知的轮次及其 32 次预留。第二轮租约 45177 ms 后确认取消释放。
  证据 `Desktop/test-results/workers-package-crash/verification.json`。未启动目录包中的
  Desktop 主程序，未安装、升级或切换快捷方式，不代表真实第三方客户端或真实账号通过。
- 同次源码构建复跑 v1 `verify-external-connectors.mjs` 浏览器 20 组和
  `verify-external-connectors-electron.mjs` 后台 Electron 18 组，均通过。仅隔离测试配置，
  不是真实 Hermes 网关。

### E：账号归属与到期回收（晚于 e02 目录包）

- 账本只通过主窗口受限桥读取。600 轮临时 SQLite 测试以错误的解密器逐页查完 60 页，
  核对总量、无重复和不可跨归属使用游标。大小缓存跟随本连接写入和第二条 SQLite 连接
  的提交失效；不缓存授权。测试首次把替换 BLOB 当作追加，差 43 字节，已按旧密文实测值
  修正断言并复跑。桌面 22 组通过，含撤权、轮换后查看与刷新脱敏账本。
- `verify-worker-crash.ts` 再次实测 SDK 退出 16 ms、租约 45080 ms，两次模拟请求。
  关停百工并重启后原测试账号能盘点两轮；改账号或仅改渠道均返回零轮，拒绝旧绑定和
  跨账号游标。证据 `Desktop/test-results/workers-crash/verification.json`，非真实双账号。
- 加入到期策略后，回归集合 169/169。模拟时钟精确覆盖七天前一毫秒、到期、重开账本、
  标签保护、手动取消、未验收、归档、仍有运行器、未确认退出、权限变化、故障重试及第二个
  七天去重窗口。另用临时 SQLite 触发器拒绝真实更新，验证 Windows Node 宿主仍可启动、
  状态报告失败、原连接可读原回答；移除测试触发器后重启才核准回收。不是物理断电。
- `verify-workers-electron.mjs` 23 组通过、20 次回环模拟调用，验证到期选项默认关闭、
  配对确认提示、验收后取消及取消后手动申请回收。后加的失败提醒只验证了宿主状态、
  类型检查和构建，未在 Electron 人为触发 SQLite 故障。此版本未重新打包。
- 清单和回收仅由百工管理自身账本。没有通用设备存储页接入、工程目录删除、SDK 残留回收、
  历史数据迁移或真实账号清理。未把逻辑回收等同磁盘擦除或账本容量无限滚动。

### C/D/F：受限语法检查与宿主证据

- Windows x64，重新暂存 `5309624e5deff3d8fee031f0853fe7e07bc68801` 与 Node 24.16.0。
  `verify-worker-runtime.ts` 实测固定 `--check` 加标准输入，含顶层抛错的合法模块仅做解析，
  错误 CommonJS 返回 1 和行号；原始诊断未进入证据。超长输入、异常后缀、撤权、取消均拒绝。
  默认 Step SDK 仍只暴露两种工具，模拟模型发起通用命令未成功。`verify-worker-read.ts`
  和 `verify-worker-acp.ts` 通过（后者派工部分为模拟执行器）。
- 首次 Electron 新用例在第 20 次模拟请求后 `wait: worker:unconfirmed`，新模板未到模型。
  定位到宿主代理沿用旧工具列表，改成发现、运行时与代理共享 `workerTools`。
  `tests/worker-model.test.ts` 用真实回环代理与替身上游核对 5 次请求仅 2 次转发，
  默认和自定义模板无校验工具，校验模板无通用命令。模板同名不提权，重开账本保留证据，
  其他连接无权读取。类型检查、构建和既有回归集合 172/172 通过。
- 修复后 `node scripts/verify-workers-electron.mjs` 24 组通过，24 次回环模拟请求，
  `Desktop/test-results/workers-electron/verification.json` 无错误。隔离工作树上验证
  `clean.mjs` 退出 0、`broken.cjs` 第 1 行退出 1、两份输入 SHA-256 和越界路径拒绝。
  模拟模型故意声称全部通过，CLI 结果和桌面仍显示宿主观测的失败；同键重试不再调用模型。
- 此检查不运行测试套件，不执行项目脚本，不提供写入、通用 Shell 或额外网络权限。
  未验证真实模型能否主动选择正确工具，未验证真实工程写入，也未更新 e02 目录包。

### C/D/E：隔离修复与重启边界

- `verify-worker-read.ts` 编译独立的 Windows 读、写助手。实测越界路径、目录联接、硬链接
  （包括提案后新增）、匹配不唯一、同内容换文件、原文改变、最终权限检查拒绝或抛错均未写入。
  测试文件写入、刷新、回读成功后，重放同一提案被拒绝。
- `tests/worker-journal.test.ts` 使用临时 SQLite 和测试加密器。覆盖无法预览或序列化超限、
  错任务/轮次/摘要、撤权、拒绝、阻止提前验收/回收/续接、写入回执丢失和重启恢复。
  人工置为 `applying` 后重开账本只得到 `unknown`，没有再写。不是物理断电测试。
- `verify-workers-electron.mjs` 25 组通过，28 次模拟模型请求。临时 Git 仓库的 `broken.cjs`
  在本机批准前不变；点击 Diff 的应用按钮后隔离副本更新，源文件不变。续轮语法检查退出 0，
  输入 SHA-256 与应用回执一致，再由调用方验收。不是项目测试套件或真实工程写入。
  此轮早于预览长度与权限异常防护的最终构建。
- 本地复核设备存储快照 `7f162319`。旧版仅对图片预览、两类浏览器 HTTP 缓存和过期崩溃
  日志提供清理，不拥有百工资源。账本统计不等于磁盘可释放空间；不得加入清理小计，
  不得由页面扫描工作树推断归属。旧快照的历史验收不计入本次通过项。

### A/F：Windows x64 e03 目录包与独立客户端

- 当前源码 `typecheck`、`build` 通过，外部委托、百工、凭据和任务工作树测试 174/174 通过。
  v1 浏览器 20 组、后台 Electron 18 组复跑通过。没有调用日用 Hermes。
- `D:/DFSC Builds/workers-20261219-e03/win-unpacked`，electron-builder 26.0.12，禁止发布。
  `resources/app.asar` SHA-256 `ac60bc163cb704da2ab36d3cfb280a943b36705c036f5ac4f7dbde8b1f8343a9`。
  `verify-worker-acp.ts` 以 `DFSC_VERIFY_WORKER_PACKAGE` 指向目录包，核对 e02 的六类文件
  及新增写助手共七项 SHA-256，`dfsc.cjs` 为
  `6e55a0c7b827dd9236acd8926373e8e6394564050d977f0de0bed70a0d236a03`。
  包内 ACP 三轮、取消、身份隔离，MCP SDK、CLI 返工验收通过（模拟执行器）。
- 显式提供 `DFSC_VERIFY_CODEX_EXE` 时，使用 Windows Codex CLI 0.177.4 的独立 app-server，
  空白配置、文件凭据后端、不可用的本机模型地址、临时线程。实际 MCP 客户端启动包内 stdio，
  发现十个工具，通过 `mcpServer/tool/call` 执行发现、派工、同键重放、等待、结果和验收。
  测试脚本指定调用，模拟执行器只执行一次；没有 Codex 模型自主选工具、登录或计费。
- `verify-worker-runtime.ts` 以包内 Node 和 Step SDK 通过受限工具、语法核对、取消和续接，
  上游模拟。`verify-worker-crash.ts` 源码 Node 宿主强退后 SDK 退出 14 ms，重启保留
  `unconfirmed/unknown` 和 32 次预留，另一次租约在 45490 ms 确认取消与释放。
  模拟切换账号和渠道看不到其他归属。证据 `Desktop/test-results/workers-package-crash/verification.json`。
  未运行目录包 Desktop 主程序、未安装升级、未切换日用。未验证真实模型、Orca 或 Hermes。
- 源码桌面构建启用 `DFSC_VERIFY_CODEX_EXE` 运行 `verify-workers-electron.mjs`。第一次在
  配对退役项目时返回 `worker:scope`；改用仍登记的测试项目、独立只读连接和 `codex.txt`。
  重跑 26 组通过，30 次回环模拟请求，无错误。Codex 0.177.4 app-server 实际走 MCP
  发现、提交、同键重试、等待、读结果、验收，Electron 管理的 Step SDK 通过原生助手
  读取一次样本，CLI 核对同一轮已验收。`Desktop/test-results/workers-electron/verification.json`。
  未向 Codex 发起模型轮次，未授权真实 Step 调用。此项不等同于目录包主程序测试。
- 晚于 e03 构建：修复操作注册在连接的在途任务中，撤权等待本连接助手终态落盘，
  不等待无关连接。占用中与结果不明分别反映在清单中。临时 SQLite 与受控助手测试
  检查等待顺序、授权失效和最终 `stale` 记录；`worker-journal`、`worker-tasks` 28/28
  及类型检查通过。此更改尚未包含在上述 Electron 验收或目录包内。

### D/E/F：派工存储与 e04 互操作

- Windows x64 `typecheck`、`build`、`git diff --check` 通过。`tsx --test --test-concurrency=1`
  运行 `external-connector-*`、`worker-*`、`auth-vault`、`task-workspaces`、`settings-search`
  共 182/182 通过。SQLite 触发器强制交还轮次写入失败，确认同一事务的交接摘要回滚、
  重开后控制权仍在本机；移除测试故障后再交还，摘要计入私有材料。
- 旧存储快照仅复用设置入口位置和按资源所有者处置的方式，不引入旧版清缓存权限。
  当前「派工存储」按绑定账号和渠道统计逻辑大小，不是完整设备磁盘统计。
  `verify-workers-electron.mjs` 启用 Codex 探针，27 组通过，30 次模拟模型请求，
  `Desktop/test-results/workers-electron/verification.json` 无错误。设置搜索定位、640/1280 宽度、
  待审批状态、详情内批准回收、回答字节减少、私有材料大小和轮次数不变、同键重放通过。
  截图 `worker-storage-640.png` 和 `worker-storage-1280.png`。包含撤销等待及交接事务的构建；
  撤销与助手并发的精确时序由受控测试覆盖，不是物理断电。
- 新目录 `D:/DFSC Builds/workers-20261219-e04/win-unpacked`，未发布。`resources/app.asar`
  SHA-256 `a795f706b0b210494edfb7d6e091328a543c109027dab0e996740a62bb86d948`。
  `verify-worker-acp.ts` 重新核对七项文件摘要，包内 ACP、MCP SDK、CLI 和 Codex 0.177.4
  app-server 探针通过。使用模拟执行器。`verify-worker-runtime.ts` 使用包内 Node、Step SDK
  和模拟模型通过；源码 Node 宿主 `verify-worker-crash.ts` 强退后 SDK 退出 15 ms，
  重新打开保留未确认状态和 32 次预留，下一任务租约 45077 ms 确认释放。关闭入口后模拟
  账号和渠道切换，旧索引版本失效，旧绑定和分页被拒，另一归属的三类占用均为零。
  证据 `Desktop/test-results/workers-package-crash/verification.json`。
- `DFSC_VERIFY_ACP_SDK` 指向独立 npm 前缀 `D:/DFSC Builds/workers-acp-sdk-2.15.0`，
  单独安装 `@agentclientprotocol/sdk@2.15.0`、`zod@4.1.12`，不打入客户端。与
  `DFSC_VERIFY_CODEX_EXE`、`DFSC_VERIFY_WORKER_PACKAGE` 同时设置运行 `verify-worker-acp.ts`。
  ACP v1 `buildSession` 携额外目录明确返回 `-32602`；正常建会话、三轮文本、工具开始和
  结束 ID 一致、流式取消、续接、EOF 均通过。首次工具事件样本使用非 UUID `read-1` 被
  受限客户端拒绝，改用宿主同格式 UUID 后通过，未放宽解析。独立 SDK 通过不代表 Orca
  或 Hermes 已实测。未启动包内 Desktop 主程序、未安装或切换日用，未使用真实模型或工程。

### B/D/F：包内主程序及渠道隔离

- 后续增加 `node scripts/verify-worker-package.mjs`，仅对该进程设置 `DFSC_VERIFY_WORKER_PACKAGE`
  为目标 `win-unpacked` 绝对路径。启动前核对 `app.asar` 内的主入口与当前 `dist/main.cjs`
  字节相同，使用专用测试目录和后台验收启动器。初次 e04 运行在关闭后才读取 Playwright
  进程对象，未确认退出码；改为启动时保存句柄。e04 重测通过下述三项，未打开日用配置。
- 回归发现相同账号 ID、不同计费渠道时，实际派工被拦截，但管理快照和按 ID 撤销仅校验账号。
  `worker-journal.test.ts` 新断言在修复前失败。修复后模拟切换渠道，旧连接不显示、
  调用/撤销/轮换被拒，切回可再核对原连接。主进程同时校验已应用和已保存渠道，
  接入面板随索引的账号绑定变化重新挂载。关闭整个入口仍是全局操作并在确认框明示。
- `D:/DFSC Builds/workers-20261219-e05/win-unpacked`，`resources/app.asar` SHA-256
  `b5106148b3cb5de432bdd46622cf0c16bbdd47b1b4c76755adbc1e7304e5e6fb`。生产构建、类型检查、
  上轮回归集合加 `plugin-host-account` 与 `plugin-frontend-account` 共 192/192 通过。
  `Desktop/test-results/workers-packaged-desktop/verification.json`：
  未配对的后台请求正常退出且未创建 Step 目录或百工账本；独立桌面首次启动默认关闭，
  包内 Node/CLI 路径匹配，启用后仍无账号，拒绝测试模型端口和配对；同一测试目录重启保留
  开关，仍拒绝配对，禁用成功。两次主程序退出码均为 0。未安装、升级、签发或切换快捷方式。
- e05 包内七项摘要、ACP SDK、Codex MCP、MCP SDK、CLI 与运行时探针复跑通过，
  客户端测试仍为模拟执行器，Step SDK 上游仍为回环模拟。源码宿主搭配包内运行时，
  强退后 SDK 退出 21 ms，重开保留未知状态与 32 次预留，另一次租约 45580 ms 确认释放。
  不据此推定真实凭据下包内后台冷启动、切换付费渠道、模型表现或工程写入已通过。
- 同版源码隐藏 Electron：`Desktop/test-results/workers-electron/verification.json`，
  27 组通过，30 次模拟模型调用，错误列表为空。Codex 0.177.4 通过 MCP 完成发现、
  派工、重放、等待、取结果与验收；未调用 Codex 模型，无真实账号。

## Windows e06 · 2026-12-19

基线仍为 `ee2fa8b3` 加本工作树未提交修改。下列结论按执行环境区分，取代上文同项旧结果。

| 阶段 | 本轮实测 | 边界 |
| --- | --- | --- |
| A | `verify-external-connectors.mjs` 浏览器 20 组、`verify-external-connectors-electron.mjs` 隐藏 Electron 18 组通过 | v1 夹具，不是 Hermes 实机 |
| B/C | 包内 8 项 SHA-256 对照通过；ACP SDK 2.15.0 会话、流式工具、取消、续接、EOF 和额外目录拒绝；MCP SDK、CLI、Codex 0.177.4 app-server 通过 | 独立客户端，模拟执行器；未用 Codex 推理，未证实 Orca、Hermes、OpenClaw |
| C/D | `workers-electron/verification.json` 28 组、31 次回环模拟请求，错误列表为空。隔离基线的 `positive(0)` 故意实现错误；模型声称全通过，CLI 仍返回双摘要、共 3 项与失败编号 `[2]`，桌面显示 2/3 和第 2 项失败 | 源码隐藏桌面、真实受限 Step SDK，非真实账号。隔离写入仅测试仓库 |
| D/E | 账号监听重连、拒绝异渠道、更新期间禁止恢复、撤销其他绑定时拒绝陈旧确认并保持当前连接可用，`worker-journal.test.ts` 定向通过 | 真实本机管道，模拟身份。未验证真实登录、续期、凭据保存失败或跨账户 UI 操作 |
| E | `workers-package-crash/verification.json`：强退后 SDK 15 ms 退出，恢复为 unconfirmed / unknown，保留 32 次预留；另一次租约 45392 ms 后取消并确认释放 | 源码 Node 宿主 + 包内运行时，模拟模型。不是 Windows 关机试验 |
| F | `workers-packaged-desktop/verification.json` 三组通过，拒绝未配对后台启动、默认关闭、拒绝模拟账号注入和无账号配对、重启保留开关再禁用 | 隔离 Windows x64 目录包，未安装、未切换日用、未验证真实授权冷启动 |

包：`D:/DFSC Builds/workers-20261219-e06/win-unpacked`，`resources/app.asar` SHA-256
`c75cbb502de0849cd6fa82cbe40a0f79303cc8621c1deaa57beac35ce8ef3a04`。JSON 均相对
`Desktop/test-results/`，后续同名探针会刷新。生产构建与类型检查通过。192 项回归
通过后增加了撤销其他绑定的交互，复跑对应 `upgrade blocks` 定向用例及上述桌面验收。
资源详情可分别核对加密私聊、摘要、修复材料的大小和回答到期复核时间；不改变回收授权。

`verify-worker-runtime.ts` 分别对本地及 e06 包内运行时执行：独立 QuickJS/WASM
进程跑 `src/plugin-frontend-capabilities.mjs` 的 `frontendPermission`，4/4 通过；
替换为恒假实现，正确报告第 1、2 项失败。非法数据、静态导入、宿主 API、异常、
无限循环、堆超限、撤权和取消均未产生通过结果。输入来自探针，不是实际模型派工。
这不是任意仓库测试命令的系统隔离，也不是 Node 或全量 CI 执行。

待授权：独立环境真实账号、额度和限定工程试运行。测试 profile 禁用真实账号，
不能复用日用凭据或将模拟模型开关带入目录包。逐任务记录基线、允许文件、请求/轮次、
宿主证据、主控验收、返工、介入时间和实际可查用量；费用未知不得推算节省。

## Windows e07 · 2026-12-19

- C/E：`discover.profiles` 返回实际模型、工具、隔离要求、空 Skills、交付格式、执行上限与
  `profileRevision`。`worker-*.test.ts` 56/56，覆盖模型或指令变化、非法指纹、拒绝旧版续派、
  重启后保留旧回执和结果版本。类型检查、生产构建通过。旧试验轮次无指纹时不猜测相容性。
- D：`Desktop/test-results/workers-electron/verification.json` 29 组通过、31 次回环模拟请求、
  无错误。CLI 在首次模型调用前拒绝失配版本；审批后的自定义模板按版本派工，重启后相同
  输入返回原回执、结果指纹不变。真实 Step SDK，非真实模型。
- F：`node scripts/package-verification.mjs "D:/DFSC Builds/workers-20261219-e07" --dir`
  （Desktop 目录）生成 `package/win-unpacked` 和 `source-receipt.json`、`package-integrity.json`。
  EXE SHA-256 `6fef224435314ede2ad77084f2b715efc0b222be3b389be28f1490634522d5dc`；
  app.asar SHA-256 `f2f8eb257f699846685aff02949e32c032561f583a21206999e79e176bcdb3c1`。
  八项摘要通过；独立 MCP SDK 拒绝失配指纹，CLI 可核对结果版本，Codex 0.177.4
  app-server 从发现结果取默认模板指纹，指定版本提交、重试、等待、查询、验收成功。
  ACP SDK 2.15.0 三轮探针和包内运行时探针通过。协议探针仍为模拟执行器，未用 Codex 推理。
- CI：复现 `Unassigned acceptance script: verify-worker-package.mjs`，补入 Windows `sessions`
  组，显式排除 Windows 专属探针的 macOS 投影。本机 `scripts/ci-*.test.mjs` 61 项通过、
  1 项平台跳过，`scripts/windows-ci-summary.test.mjs` 11 项通过。以本地 v018 目录包验证
  `CI_WINDOWS_GROUP=sessions` 和 `CI_COLD_SUBMISSION_EXE` 路径选择；独立隐藏桌面三组通过，
  结果见 `Desktop/test-results/workers-packaged-desktop/verification.json`。未运行托管 CI、
  v018-resident 候选包、安装器或实际 macOS。未登录、消耗计划额度、向真实工程派工或发布。

## Windows 源码 · e07 之后 · 2026-12-19

- E：`task-workspaces.test.ts` 的 `checkout quota` 在临时仓库实际创建一个隔离工作树，
  另注入七条未确认创建意图补足名额。移动目录但保留登记、移除工作树但保留分支、
  原路径出现无关内容时均不放行。三者均已消失时准入一项，重开 SQLite 后原回执和回答
  仍可查，额外新任务继续被限流。测试使用合成加密器和模拟执行器，未写真实工程。
- `worker-projects.test.ts` 覆盖多轮只占一项、未验收、运行器占用、核查失败、撤权、
  核查挂起时原回执仍可返回、轮换后拒绝错误归属及旧结果访问。轮换用模拟授权回调；
  仅资源核销允许按宿主归属签名跨代核对，不授予新凭据旧会话访问权。
  Git 检查在共享写队列外，五秒是继续检查的软截止，不是操作系统 I/O 中断保证。
  仅 Git `show-ref --exists` 返回 2 表示引用缺失，先后两次核对；旧 Git、reftable、
  重定向或多链接的 packed-refs 不核销。不能与外部 Git 写入组成原子事务。
  只归还名额，不移除目录、登记、分支、绑定或证据。
- C/E：`discover` 增加当前连接代次的长期实例引用和 `afterInstance` 游标。
  重开 SQLite 核对公开引用，其他连接不得发现；结果和续派仍走原授权与代次检查。
  e07 目录包不含上述改动。

## Windows e08 · 2026-12-19

- A–E：`corepack pnpm typecheck`、`corepack pnpm build` 通过。串行运行
  `external-connector-*.test.ts`、`worker-*.test.ts`、`auth-vault.test.ts`、
  `task-workspaces.test.ts`、`settings-search.test.ts`、`plugin-host-account.test.ts`、
  `plugin-frontend-account.test.ts` 共 198/198 通过。33 个可见实例分两页读完；
  排除撤权模板、旧代次、接管中的最新轮次，不暴露本地标签或控制权代次。
- D：`Desktop/test-results/workers-electron/verification.json` 29 组、31 次模拟模型请求、
  零错误。隐藏源码桌面批准隔离实例后 CLI 可发现、翻页，续派后仅列最新轮次。
- F：`D:/DFSC Builds/workers-20261219-e08/package/win-unpacked`，Windows x64 v018；
  EXE SHA-256 `bc2c89704866c7aa57c5e13d9f6f275403c4908d62d39885265fe72f372bc354`，
  app.asar SHA-256 `722a3d159dfa2dc407aa7db0d6c1dd5cbdb2ce29512d9d37076e1b3a1a2e9abe`。
  `verify-worker-package.mjs` 比对包内主进程及客户端与本次构建，隔离桌面三组通过：
  未配对后台启动不初始化，默认关闭，拒绝测试账号及无凭据配对，重启保留开关后禁用。
- `verify-worker-acp.ts` 源码和包内入口均通过：ACP SDK 2.15.0 流式、取消、续接，
  MCP SDK 空实例页游标、派工返工、CLI 核对结果、Codex app-server 0.177.4 MCP 验收。
  模拟执行器，无 Codex 推理。`verify-worker-runtime.ts` 使用包内实际 SDK 与模拟模型，
  受限工具、语法检查、QuickJS `frontendPermission` 4/4、变异反例和取消通过。
- `verify-worker-crash.ts` 用源码 Node WorkerHost、包内 SDK 和模拟模型。宿主中断后
  SDK 11 ms 退出，任务 `unconfirmed`、释放 `unknown`，保留 32 请求预留；另一轮租约
  45139 ms 到期，`cancelled`、释放 `confirmed`。两次模型请求；断开后两条账本记录仅对
  原模拟账号和渠道可见。不是整机断电或 Windows 关机测试。
- 尚无真实登录、计划用量、真实工程派单、安装升级、托管 CI 或 macOS 实测。未修改日用环境。

## Windows e09 · 2026-12-19

- C/E：已批准长期保留的实例，后续轮次在验收或休眠并确认退出后产生可用的 `resumeFrom`。
  `worker-journal.test.ts` 实测跨 SQLite 重开、前代标识无效、拒绝占用中恢复、重放、
  第三轮仅带第二轮公开回答、第四轮归档后不可续派。普通任务验收仍封存。
- D/E：配对页可选累计请求上限，按连接和本机账本预留；可用数不向外部暴露。
  `worker-journal.test.ts` 覆盖并发预留、部分余额、跨天重开、返工、私聊、拒绝重复结算和
  超额后重放原回执。`worker-model.test.ts` 仅剩一次时并发请求只有一次到达模拟上游。
  这是宿主转发次数，不证明模型实际计费。累计上限配置用第二版加密记录，最后一个受限
  连接撤销后回到第一版；Windows 模拟账号实测重启、轮换、撤销和剩余普通连接连通。
  未用旧版二进制做降级试验。旧委托 v1 配置不参与这一版本切换。
- 构建与类型通过。综合回归 200/200，随后增加配置版本保护，最新 `worker-*.test.ts`
  62/62。`Desktop/test-results/workers-electron/verification.json` 源码桌面 31 组通过，
  32 次回环模拟请求，零错误；含 720/1280 明暗主题、限额确认、2 次用尽、重启重放、
  轮换后新请求拒绝、第三轮实际 SDK 恢复。此轮桌面验收在增加配置版本保护前执行。
- F：`D:/DFSC Builds/workers-20261219-e09/package/win-unpacked`，Windows x64 v018。
  EXE SHA-256 `385a02932ab3149c2e71d8e0f28699db69f1b560d0b1cd88ef9862cd099cc771`；
  app.asar SHA-256 `b57bf2e8b6358efb72bd8eb97f944d45e833dd39c7351ec6ee0fd00482100a9b`。
  含配置版本保护。`verify-worker-package.mjs` 核对包内主进程与客户端，隔离桌面三组通过。
  `verify-worker-acp.ts` 包内 ACP SDK 2.15.0、MCP SDK、CLI、Codex app-server 0.177.4
  通过，模拟执行器、无 Codex 推理。`verify-worker-runtime.ts` 包内实际 SDK、模拟模型、
  QuickJS 4/4 与反例通过。
- `verify-worker-crash.ts` 源码 Node WorkerHost + e09 SDK，累计 33 次。强制结束测试宿主后
  SDK 23 ms 退出，任务 `unconfirmed`、释放 `unknown`、预留 32 次不退，重开剩 1。
  第二轮 45263 ms 后租约到期、取消并确认释放；余额 0，新派工拒绝，旧回执可取。
  共 2 次模拟转发，不是 33 次实际使用。没有真实账号、工程或计划用量。
  [自用试运行清单](DFSC_WORKERS.md#首次自用试运行清单)当时仍待明确授权。

## Windows e10 · 2026-12-19

- A：旧委托浏览器 20 组、隐藏原生桌面 18 组通过（本轮模板选择改动前）。
  e10 类型与构建通过。`external-connector-*`、`worker-*`、`auth-vault`、
  `task-workspaces`、`settings-search`、`plugin-host-account`、`plugin-frontend-account`
  串行综合回归 202/202，无跳过。
- B/C：按连接收窄内置模板。Windows 测试配对实测无效列表被拒、限制跨重启及轮换，
  加密设置版本随授权从 1 到 2 到 3 再回到 2 和 1。没有使用旧二进制降级。
  `verify-worker-acp.ts` 在源码构建与包内客户端均通过：模拟执行器仅授权 `explorer`，
  ACP stdio 与 SDK 2.15.0 三轮、取消和续接；MCP SDK 拒绝 `default`、派工与返工，
  CLI 核对结果，Codex app-server 0.177.4 经 MCP 发现、派工、重放和验收，无 Codex 推理。
- D/E：`Desktop/test-results/workers-electron/verification.json` 隐藏源码桌面 35 组通过，
  32 次回环模拟模型请求，零错误。含窄窗、明暗、配对只选探索、拒绝省略模板与越权请求、
  接入页账本打开详情、侧栏键盘翻轮与撤权失效、设置账本打开旧轮并回到最新轮次。
  见同目录 `pair-light-720.png`、`worker-history.png`。SQLite 测试另验修复续派后旧轮
  不返回差异原文及资源；跨任务或陈旧锚点拒绝。e09 不含历史导航及内置模板限制。
- F：Windows x64 v018 目录包 `D:/DFSC Builds/workers-20261219-e10/package/win-unpacked`。
  EXE SHA-256 `6d222c394bc2a76ad88b62b44d8379eb4bec8cdaf9f59218934c281c2a9a5904`；
  app.asar SHA-256 `f2b80c7a85734df03d89f569f49143f15841272f81d595381427afe0d5deded3`。
  `verify-worker-package.mjs` 隔离桌面三组通过（无配对后台拒绝、无真实凭据不能配对、
  复开及关闭）。`verify-worker-runtime.ts` 实际 SDK、模拟模型，受限工具、取消、语法
  和 QuickJS 4/4 及变异反例通过。
- `verify-worker-crash.ts` 源码 Node WorkerHost + e10 SDK，模拟转发 2 次。强退后 SDK
  13 ms 退出，状态 `unconfirmed`、释放 `unknown`，保留预留 32；第二轮 45543 ms 租约
  到期，取消并确认释放，累计余额 33 → 1 → 0，后续新请求拒绝。非整机断电。
- 未使用真实账号或计划额度，未试写真实工程。未验 Orca、Hermes、OpenClaw、macOS、
  安装升级、托管 CI 或真实授权冷启动。未发布、未切换日用。

## Windows e11 · 2026-12-19

- B/C：Explorer 新增 `dfsc_search_file`。每次只通过 Windows 受限读取一个小文件，在宿主
  内筛选字面量，原始文件不作为搜索工具结果传给模型。模板指纹随工具变化，旧任务仍按
  原版核对，不自动换版续派。`worker-model.test.ts` 覆盖工具白名单、行号、长度与截断；
  `verify-worker-read.ts` 重跑越界、链接、撤权、替换、写入回读及重放保护通过。
- 重备 Step Code `5309624e5deff3d8fee031f0853fe7e07bc68801`，Node 24.16.0。
  类型、生产构建、与 e10 同范围综合回归 203/203 通过。`verify-worker-runtime.ts`
  本机与包内 SDK 均通过：模型只接到第 2 行命中，越界搜索拒绝后仍能读授权文件；
  普通 ACP 目录不允许 Validator 跑隔离用例，收到失败事件后可以继续下一轮。
  模拟模型；QuickJS 4/4、变异反例、语法、禁用命令、取消与续接通过。
- D：隐藏源码桌面 `Desktop/test-results/workers-electron/verification.json` 35 组通过。
  Codex app-server 0.177.4 经 MCP 向仅允许 Explorer 的连接派工、重放、验收，
  CLI 核对 `evidence.searches=1`、`reads=0`（工具调用次数，不代表宿主没有读文件）。
  无 Codex 推理，Step 端使用回环模拟模型。
- E：源码 Node WorkerHost + e11 SDK，两次模拟请求。强退后 SDK 29 ms 退出，任务
  `unconfirmed`、释放 `unknown`，保留 32 次预留；另一轮租约 45282 ms 后取消并确认释放，
  可用数 33 → 1 → 0，新请求被拒。不是整机断电。
- F：`D:/DFSC Builds/workers-20261219-e11/package/win-unpacked`，Windows x64 v018。
  EXE SHA-256 `52e417c0b6474b6890de351f71a42d721b33bd95f1c905ba99c1eb443eb98a59`；
  app.asar SHA-256 `537f6e1f8a00d6041bb78d6c1ffe5f7727c998fe893e9b66329c33f61b50b984`。
  目录包隔离桌面三组通过。包内客户端 `verify-worker-acp.ts` 通过，含 ACP SDK 2.15.0
  读取及搜索事件顺序、ID、状态，MCP SDK、CLI、Codex app-server 及目录申请，模拟执行器。
  [真实试运行](DFSC_WORKERS.md#首次自用试运行清单)当时仍需授权。未动日用环境。

## e11 真实试运行

2026-12-20，沿用上节 Windows x64 目录包及摘要。独立用户目录，本机用户登录 Step Plan
并配对，Codex 通过包内 `dfsc.cjs run --json` 派工。锁定 `step-5` 模板指纹，
每项只提交一次，按原任务和轮次验收。以下为本机账本 ID 前缀，完整回执在试验目录保留。

| 任务 / 轮次 | 宿主耗时 | 请求 | 独立验收 |
| --- | ---: | ---: | --- |
| Explorer `b03ce758` / `9cd86ab4` | 59.164 s | 8 | 四文件只读快照，20 次搜索、4 次读取；核对工具白名单、读取边界、字面量匹配和截断行号通过 |
| Validator `96e9d326` / `6c0c1521` | 15.102 s | 3 | 隔离 QuickJS 7/8，复现第 5 条失败，根因正确。模型误称第 6 条，以 `failed: [5]` 和原用例纠正 |
| Repair `53f66082` / `6233d003` | 21.349 s | 4 | 另一工作树，仅在 `FRONTEND_PERMISSIONS` 增加 `appearance.background.apply`。用户审核并应用后核对磁盘、差异和测试，再验收 |

回放 DFSC `38ad7cf8` 的 `plugin-frontend-capabilities.mjs`，专用仓库基线 `44a9e842`。
工作树 LF 与原目录 CRLF 规范化后相同。应用前后 SHA-256 前缀 `5b3da70634a6` →
`2ddd415f17a0`，与提案一致。测试和用例未改，包内 Node 8/9 → 9/9；
独立重跑包内 QuickJS，原工作树 7/8、修复工作树 8/8。原仓库干净，隔离成果保留。

3/3 已验收，均 `release: confirmed`，无返工、无工具失败。累计上限余量 96 → 81。
宿主共 95.615 秒，首次意图至最终验收约 18 分 6 秒（含等待和人审）。`reported: 0`
不代表零消耗；总 Token、主控用量、主动介入时长及费用未知，无同类对照，不推断节省。
未在日用仓库写入，未跑托管 CI、安装升级、真实授权冷启动或第三方编排器实机。

## 二期 G：时间线与只读观察（开发中）

Windows 源码。`Desktop/` 下 `corepack pnpm typecheck` 通过；
`corepack pnpm exec tsx --test --test-concurrency=1 tests/worker-journal.test.ts tests/worker-tasks.test.ts tests/worker-protocol.test.ts`
43/43 通过。测试用独立临时目录、SQLite、可逆测试加密器和受控执行器，不使用一期账户。

- `worker-journal.test.ts`：旧授权无新增记录；启用留存后外部正文不含宿主拼入的模板指令。
  同轮文本合并不跨工具开始、结束；模拟时钟第 44 秒读取，45 秒租约仍到期。
  再次打开账本，原键返回原回执，未重复执行。无效游标、跨任务、授权失效被拒。
- 保存首条事件失败时准入记录回滚。回答回收移除回答副本，保留派工和工具记录；
  单独清除时间线保留原公开回答及幂等回执。已验证验收事件、清除前释放条件及迟到追加保护。
  Windows 配对测试覆盖设置版本 1–4 和重启。首次留存写入才把 SQLite `user_version`
  升至 2，避免旧宿主遗漏回答副本。未用旧二进制降级。
- 本次未验证桌面操作、真实 safeStorage、带时间线的进程强退、跨页长流和目录包。
  现有 e11 目录包不包含以上更改。

## 二期 G/H：配对与协作主区（2026-12-20，开发中）

- 源码 `corepack pnpm build` 后 `node scripts/verify-workers-electron.mjs`，隐藏窗口、
  独立 fixture 档案、本机回环模型。`Desktop/test-results/workers-electron/verification.json`
  本轮 35 组通过，30 次模拟请求、错误列表空，未启用 Codex 探针。没有真实账户调用。
- 配对页默认不勾留存，明确确认后连接显示已授权，新表单复位；从侧栏打开主区不弹窗，
  运行中分别检查调用方消息和流式回答。展开详情后原有停止、历史导航、接管、私聊、
  交还、修复审批和验收路径通过。第二轮到达后两轮同屏，公开区不含私聊或注入的交接摘要。
  未开启留存的任务注明缺少原文。撤销项目后已打开的历史详情失效。
- 本轮图像：同目录 `pair-dark-720.png`、`worker-live-conversation.png`、
  `worker-collaboration.png`、`inspection.png`。后续工具折叠及控制事件合并不在该截图中。
  调整后 `corepack pnpm typecheck`、`corepack pnpm exec tsx --test tests/worker-transcript.test.ts
  tests/worker-sidebar.test.ts`（4/4）通过，覆盖重叠页、交错工具、旁白边界、回答清除及状态合并。
- 尚需复测折叠后的 Electron 展示、切换阅读位置、长记录及权限失效缓存、身份和控制区、
  协作页明暗窄窗键盘与减少动效。非二期目录包或真实试运行结论。

## 二期 H/I：公开读取与参与者（2026-12-20）

- 只读复核发现主区轮询带回未渲染的私聊和补丁，已改为授权时间线自带公开阅读投影。
  `worker-journal`、`worker-tasks`、`worker-transcript`、`worker-sidebar` 共 40/40；
  覆盖非法外观拒绝、改名后旧轮署名、重启、凭据不轮换、无私聊字段，以及工具折叠逻辑。
- `corepack pnpm build` 后重跑 `node scripts/verify-workers-electron.mjs`，后台 35 组、
  30 次回环请求、零错误、未用真实账号。第一次测试因隐藏窗口取元素截图超时，改用固定
  Canvas PNG 作为上传输入，实际测试选图、预览、保存与回读；没有切换前台。
  `worker-collaboration.png` 复核两轮署名、边框、工具折叠、接管与交还，`worker-live-conversation.png`
  验证 Codex 图标加载及减少动效。Codex、Hermes Agent、OpenClaw 使用与仓库同版本
  LobeHub 图标。Orca 暂用字母 O，不宣称为品牌图标。未验证其他客户端的真实接入。
- 此轮构建早于 J 的恢复协议、转普通会话和主区控制面板，不作为这些能力的验收。

## 二期 J/K：控制权与任务管理（2026-12-20）

- 先后完成 37 组和 38 组隔离后台 Electron 验收。后一次 `test-results/workers-electron/verification.json`
  记录 44 次本机模拟请求，零页面错误，无真实账号。旧代次追加被拒，接管后的私聊不在
  公开读取、外部结果和转入副本中。人工摘要交还后仅新代次可用。审批前没有工程写入；
  错误摘要与重复审批被拒，批准后的隔离文件回读、语法检查摘要和源目录未改均已核对。
- 从主区接管，选取第一轮公开问答转入独立普通会话，确认出现在普通列表中，未选第二轮
  和私聊未复制，原任务不能再追加。核对目标使用预持久化的同一标识。中断在发布标记后
  且目标缺失时，无法区分尚未发布和用户已删除，保持待核对，不自动补建或重新派工。
- 侧栏来源、搜索、0/1/3/4+ 活动摘要、独立审批、历史只读、设置存储、回收后私聊保留通过。
  14 轮连续派工仅最后一次显式返工，键盘翻页回第一轮时挂载不超过十二轮，跳回最新，
  验收后单独清除末轮时间线，外部仍能读取该轮回答；全程恰好增加 14 次模拟请求。
- 此后修正未留存历史的状态归属、操作区与详情间草稿切换、私聊状态未确认时禁止转入、
  转入中断后普通会话已追加的处理。新增测试覆盖未完成临时文件续写、目标移走不重建、
  非法返工语义。`pnpm typecheck`、`pnpm build`（均通过 Corepack）及串行测试 417/417：
  `worker-*`、`external-connector-*`、`session-history`、`session-history-readers`、
  `session-navigation`、`session-runtimes`、`conversation-scroll`、`auth-vault`、
  `task-workspaces`、`settings-search`。Windows `verify-worker-read.ts` 原生读写边界通过。

## 二期 L：Windows g12 目录包（2026-12-20）

- `node scripts/package-verification.mjs <新目录> --dir`，Windows x64、Electron 44.4.5。
  本地目录 `D:/DFSC Builds/workers-20261220-g12/package/win-unpacked`，未提交工作树构建。
  EXE SHA-256 `2b62d35638bac5913f7069ec7a64677b54fc57bc53fa3a38221c94550c361d40`，
  app.asar `537f6e1f8a00d6041bb78d6c1ffe5f7727c998fe893e9b66329c33f61b50b984`。
  `verify-worker-package.mjs` 核对包内主进程、CLI 和密钥助手，真实目录包隐藏窗口启动、
  重启、未配对后台拒绝、未登录配对拒绝与开关持久化通过。非安装升级验收。
- `DFSC_VERIFY_WORKER_PACKAGE` 指向 g12。`verify-worker-acp.ts` 校验八项文件，
  包内 CLI、MCP SDK、ACP SDK 2.15.0 互通及另行四轮 stdio 协商恢复通过，执行器为模拟。
  `verify-worker-runtime.ts` 运行包内 Step SDK、受限工具、QuickJS 与验证器，模型为本地模拟。
- `verify-worker-crash.ts` 为源码 Node WorkerHost 加包内运行时，并非杀掉桌面或真实模型。
  两次模拟请求，异常关闭后 SDK 13 ms 退出，恢复部分正文并保持 `unconfirmed/unknown`，
  保留 32 次预留。只读观察中另一轮 45368 ms 后租约到期，`cancelled/confirmed`，
  请求余额归零后新派工被拦截。结果见 `test-results/workers-package-crash`。
- 旧 v1 `verify-external-connectors-electron.mjs` 隔离后台 18 组通过（本机模拟伙伴）。
  未做二期真实账号派工、独立第三方产品接入、日用切换、安装升级或 macOS 验收。
- **g12 不用于试运行**：源码后台 `test-results/workers-electron-g12/verification.json`
  在第 11 次模拟请求后中断。操作区切回详情出现两个发送按钮，Playwright 严格定位报错。
  原因是转入组件和操作区使用相同兄弟节点 key。已区分 key，面板改用单一互斥状态；
  验收增加草稿双向切换、单一详情及旧操作区卸载断言，不使用序号规避重复按钮。

## 二期 L：Windows g13 复测（2026-12-20）

- `D:/DFSC Builds/workers-20261220-g13/package/win-unpacked`，EXE SHA-256
  `31eb0a1ced75db0730a7081a59e3a8330be983437b4a83ff7813ca46c35de96a`，
  app.asar `9d86a2fecf9082b02446ad24d462546423b503fc481fb3b7be93f934b726741f`。
  构建、类型检查通过。上一节的串行回归增至 418/418，无跳过。新用例 `one isolated repair`
  在模拟授权缺少 ownerTag 时按预期拒绝审批，补齐测试授权后，同一任务四轮公开、
  一轮私聊、一次模拟应用，重开账本后核对同一隔离目录、顺序、隐私与验收状态。
- 复测包内八项文件、未登录隐藏启动三组、MCP SDK、CLI、ACP SDK 和独立协商、
  Step SDK 受限工具与 QuickJS，均通过。包内运行时配合 Node 测试宿主故障注入：
  SDK 17 ms 退出、已提交片段可恢复、未确认状态未伪造；持续只读观察时 45509 ms 租约
  到期，累计上限生效。`workers-packaged-desktop` 与 `workers-package-crash` 现为 g13 的证据。
- 以 g13 EXE 在后台运行 `verify-cross-session.mjs` 通过：普通会话真实 RPC/SSE、本地模拟模型，
  跨会话引用、队列、审批、取消、来源、窄窗及双语确认。非真实模型、非安装升级。
- 同一构建的源码 Electron 在后台重跑旧 v1 18 组及百工 38 组全部通过。
  `test-results/workers-electron-g13/verification.json`：44 次回环模型请求、无真实账号、
  无页面错误。草稿往返后仅一个发送入口，历史分页、接管、转入及清除通过。侧栏和顶栏
  在减少动效下均无流光动画。人工复核同目录 `worker-collaboration.png`、
  `collaboration-light-720.png`、`collaboration-dark-720.png` 和 `worker-control-dock.png`。

### g13 Windows 目录包：第二轮真实协作

- 经单独授权，专用 Step Plan、`step-5`、单连接 96 次上限，仅隔离实验仓库的四个文件。
  用户确认保留后台启动权限；试验时应用已打开，未测冷启动。非日用安装、非第三方 ACP 客户端。
- 包内 CLI 在同一 repair 任务完成调查、追加语法检查、本机接管私聊与交还、新代次续派提案、
  人工审批后复查。四轮公开请求分别为 3、2、5、2 次，接管期间余额另减 4，剩余 80/96。
  四轮公开结果未见私聊测试标记。第三轮记录一次工具失败，回执未说明原因。
- 仅隔离工作树增加一条权限，应用前后摘要与提案一致，实验源仓库干净。
  第四轮语法检查命中应用后的文件。独立 Node 从 8/9 到 9/9，QuickJS/WASM 从 7/8 到 8/8，
  用例未修改。属历史缺陷复现，非生产修复。验收返回 `accepted: true`、`release: confirmed`。
- 2026-12-20 重启复查通过：确认独立配置目录下为新进程，原连接文件摘要不变。
  账本有 59 条时间线记录，四轮均标记留存。包内 CLI 逐轮读回的公开回答与原回执一致，
  未出现私聊测试标记。第二轮已交还、第三轮已应用、第四轮已验收并确认释放写入权。
  隔离分支、基线和获批文件摘要一致，实验源仓库干净。仍为四轮、80/96，未重派或推理。

### 三期 M：架构与接管预留

- 两路独立只读复核：原生会话与受限 Worker 的选择和提交路径；工作树可读范围与进程归属。
  结论见 RFC 第 10 节。二期真实连接、模型与试验树不用于三期验收。
- Windows 源码 `corepack pnpm typecheck` 通过；`node --import tsx --test tests/worker-tasks.test.ts`
  20/20。`node --import tsx --test --test-name-pattern 'native reservation' tests/worker-journal.test.ts`
  1/1：模拟授权与目录绑定、实际 SQLite，覆盖旧写入者、重复预留、旧私聊和交还拒绝、
  重启冻结及账本版本不降级。没有启动原生实例，不代表 UI、进程退出或安全交还已通过。

### 三期 O：原生进程与撤权（部分）

- `DFSC_TEST_NATIVE_RPC=1` 下由 `node --import tsx --test` 同跑 `tests/worker-native.test.ts`、
  `tests/worker-journal.test.ts`、`tests/worker-tasks.test.ts`、`tests/session-runtimes.test.ts`，
  Windows 214/214，无跳过。`corepack pnpm typecheck` 通过。
- 隔离配置和模拟工作树绑定，实际 SQLite、暂存 Step RPC、Windows Job、本机回环模拟模型。
  从本机控制的测试行开始，预留并启动独立 `SessionRuntimes`；启动无推理，合法消息仅一次请求，
  回复写入专属历史。旧代次和撤权后提交均拒绝，重复撤权后确认进程退出。另用可延迟的模拟
  Runtime 验证启动中撤权等待退出、迟到结果不能激活。未使用真实账号。
- `WorkerHost` 内部入口尚未连至桌面操作。未验证真实项目绑定、原生界面、跨重启私有历史、
  终端与预览子进程、外部视图或交还；不可将本组结果视为端到端验收。

### 三期 P/Q：受限视图与显式确认（部分）

- Windows `DFSC_TEST_NATIVE_RPC=1`，`node --import tsx --test` 运行 `task-workspaces`、
  `worker-native`、`worker-journal`、`worker-tasks`、`worker-protocol`、`worker-acp` 六个测试文件，
  79/79 无跳过。`corepack pnpm typecheck` 通过。首次合跑交接用例时 SQLite 在测试目录回收前
  未关闭，调整测试钩子顺序后重跑通过。
- 实际 Git 隔离树和 Windows 受限读取器：选择修改、新增与删除，拒绝未批准的新文件、忽略文件、
  相邻测试输入和越界路径；未选择的已修改文件只返回基线，不能以私有内容作提案；批准后改变
  文件的读取及重用旧预览均失败。另用模拟原生执行、模拟资源退出、测试加密器及实际 SQLite
  验证重启后的摘要交接、错误调用方、过期或缺少确认、重复确认和后续轮次仍受限。
- MCP 清单与参数为内存协议测试。未验证第三方协议协商、委托人审、真实终端与浏览器排空、
  桌面操作、重启后继续编辑、修复应用后再次投影或真实账户；现有 ACP 测试仅为原有路径回归。

### 三期 N/O/P/R：本机消息、原生输入与交还（部分）

- Windows 源码 `corepack pnpm typecheck`、`corepack pnpm build` 通过。浏览器接入前的
  `node scripts/verify-workers-electron.mjs` 隐藏 Electron 39 组通过，48 次受限模拟请求和
  1 次原生模拟请求，零错误。证据 `Desktop/test-results/workers-native-1797770237305/`。
  `verify-profile-lifecycle.mjs` 后台模式两组通过。受限私聊在主时间线中右问左答，详情不重复；
  交还后从时间线撤下，原协议、转换、存储与历史检查均通过。
- 增加浏览器归属并重新构建后，`node scripts/verify-workers-electron.mjs --native-only`
  两组通过，证据 `Desktop/test-results/workers-native-1797770639507/`。实际 CLI 和受限 SDK 派单，
  同一隔离任务进入单独 Step RPC，启动不推理，原生输入后仅一次回环请求。真实内置浏览器打开
  夹具的回环页面，刷新读到更新后的标题，收起后恢复原页面归属。停止并核对时摘要初始为空、
  无文件预选。仅勾选 shared.html，原调用方拒绝无确认续派，携带确认后重新读取获准文件并验收。
  未选文件仍在原树，未进入交接与受限请求。两个测试版本不能合计为同一次完整回归。
- 这里的网页文件由夹具写入，服务器属于测试脚本，未验证原生工具改写、运行时拥有的服务器、
  终端子进程或浏览器进程退出。尚需覆盖原生附件、队列、审批、故障恢复、跨重启和多轮私有历史、
  三期第三方协商、原生窄窗及目录包。未使用真实账号、真实工程或日用配置。

### 三期增量：浏览器隔离、恢复和输入

- 隐藏 Electron `workers-native-1797771219769`、`workers-native-1797771630543` 各两组通过。
  独立浏览器未发送普通分区的标记 Cookie，停止核对后无该页面的 WebContents。后一轮用
  合成文件替代系统选择框返回值，第一条请求携带附件，模拟 SSE 暂停期间第二条进入队列，
  释放后依次回复，继续本机编辑恢复历史，原生请求仍为两次。未测试系统文件对话框本身。
- `DFSC_TEST_NATIVE_RPC=1` 下 `worker-native.test.ts` 2/2，含核对阶段重新打开 SQLite、
  恢复私有 Step RPC、拒绝旧代次及 PID 退出；不是整个 Electron 重启。此前队列与原生测试
  43/43，工作树、日志与任务测试 62 通过、2 跳过，开启上述变量后定向补跑两项通过。

### 三期增量：原生终端、页面编辑与协商

- `workers-native-1797771973935` 三组通过，`workers-native-1797772155351` 四组通过。
  后者在隐藏 Electron 中实际启动 node-pty、PowerShell 和回环 Node 服务，页面初始内容由夹具
  创建，模拟模型发出 `write_file`，自动点击夹具的一次审批，真实 Step 工具改写 shared.html，
  内置浏览器刷新核对标题。核对时已验证服务 PID、监听和旧代次输入失效。继续编辑后无重复
  推理，原配对 CLI 只读取用户选中的版本。模拟受限和原生请求各 4 次，不是实际账户试运行。
- 普通终端与 Runtime 21 通过、2 个 POSIX 跳过。ACP、协议和传输 17 通过。
  `workers-native-1797772527125` 加入关面板后大量输出与 ACP 重连后，首次审批、浏览器、
  终端排空通过，继续编辑后第二次核对未出现文件选择，不计作通过，未进入 ACP 重连。
- `workers-native-1797772733049` 确认 `worker:scope`；`workers-native-1797772872502`
  在第一次核对便捕获合成工作树内意外生成的 `Microsoft/Windows/PowerShell/ModuleAnalysisCache`。
  已明确将模块缓存定向到本机私有目录，未放宽二进制文件检查。加入终端宿主与 Job 脚本构建
  摘要检查、PTY 启动前后和输入时的目录检查、主进程有界回放确认，未改变普通终端 IPC。
- `workers-native-1797772988830` 隐藏 Electron 原生专测 5 组通过。关终端面板后服务成功
  输出 600000 字节，浏览器正常预览，实际 Git 清单仅有 `private.txt` 与 `shared.html`。
  真实 Step RPC 使用回环模拟模型，本机单次审批后改写并刷新网页，退出检查、继续编辑、
  再核对与明确选择生效。独立 ACP stdio 进程用同一配对重连，拒绝错项目和未确认指令；
  原 CLI 连接凭最新确认值续派并读取获准版本。不是第三方客户端实测，也不是 ACP 主动派单
  或可信委托审批。`corepack pnpm typecheck`、`corepack pnpm build` 和 `git diff --check` 通过。
  尚需整应用重启、故障恢复、明暗窄窗键盘与减少动效、完整回归和独立目录包验收。
- `workers-native-1797773164327` 七组、`workers-native-1797773279869` 八组通过。后者同一轮
  包含前述五组、核对时及验收后两次整应用正常退出重启、720×640 明暗两种主题下的
  reduced-motion、键盘确认及取消、焦点及溢出检查。核对重启后仍由本机控制，显式继续编辑
  恢复私有消息；验收重启后配对可读最终结果，不含合成私密标记。总计原生与受限各 4 次
  模拟请求，无额外推理。截图 `native-{light,dark}-720.png` 已人工核对。正常重启不等同
  活跃进程崩溃，仍需故障恢复、可信委托审批、整套回归、独立包和单独授权的真实客户端验收。

### 三期 O/Q/R：Windows r14（2026-12-20）

- 开启 `DFSC_TEST_NATIVE_RPC=1` 后 `worker-native`、`worker-journal`、`worker-tasks`
  45/45。仅给隔离 Step RPC 加载测试退出夹具，分别在空闲、流式回复且有排队消息时退出。
  任务冻结、私有视图关闭、原进程退出，重开 SQLite 仍禁止旧代次交还和自动重发。账本计入
  加密的恢复记录，不把该数字当作本机 JSONL、缓存或工作树磁盘总量。
- 审批、ACP、协议与传输单测 19/19。`workers-native-1797774035978` 隐藏 Electron 9 组通过，
  受限 6 次、原生 4 次回环模拟请求。包含前述 8 组以及无信任回到本机、以本机 IPC 指定
  临时公钥、篡改决定被拒、有效保留批准、重复消费拒绝、解除信任。签名由测试夹具生成，
  不代表已验证某第三方的人审策略或公钥配置 UI。实际 Diff 与扩权不接受该通道批准。
- `corepack pnpm typecheck`、`corepack pnpm build`、Windows `verify-worker-read.ts` 通过。
  `node scripts/package-verification.mjs "D:/DFSC Builds/workers-20261220-r14" --dir`，
  Windows x64，Electron 44.4.5，基于 `ee2fa8b3f8c0bed564dc70dc54c6f6b591b48833`
  和未提交改动。目录 `D:/DFSC Builds/workers-20261220-r14/package/win-unpacked`：
  EXE SHA-256 `7d56319b8d6e6e3a3e3f626804d59cced7c95d62465c55b6d15cc71b1d7b3a8c`，
  app.asar SHA-256 `0f08b11f69f3ede6a44d0ebad597eed79a7ae0bbaa9af46465f54bbb991ae129`。
- `workers-r14-package` 包内主进程、预加载、199 个渲染文件、命令行和密钥助手匹配。
  未配对后台拒绝、隔离隐藏未登录启动与重启三组通过。`verify-worker-acp.ts` 八项文件校验，
  包内 CLI、MCP SDK、ACP stdio 四轮模拟执行器互通通过。`verify-worker-runtime.ts` 包内
  Step SDK 受限工具、QuickJS、语法验证、取消与续派通过，模型模拟。
- `workers-r14-crash` 使用源码 Node WorkerHost 加包内受限 Runtime，未终止桌面程序。
  模拟请求两次，宿主退出后 SDK 20 ms 内退出，部分记录可恢复，状态 `unconfirmed/unknown`，
  保留 32 次请求预留；仅旁观时 45284 ms 后租约到期，`cancelled/confirmed`，额度耗尽阻止派单。
  以上均未使用真实账户、日用配置或第三方实机派单，未安装、升级、发布或改动快捷方式。
- 源码隐藏 Electron `workers-full-1797774176797` 43 组通过（未启用外部 Codex），
  `workers-r14-v1` 旧连接器 18 组通过（本机模拟 Hermes）。串行启用
  `DFSC_TEST_NATIVE_RPC=1` 的 Worker、旧连接器、会话、认证、工作树和终端等
  479 项测试全部通过，无跳过。此轮交还后检查为读取 HTML，未执行前端函数用例。

### 三期 Q/R：Windows r15（2026-12-20）

- 独立复核后增加 ACP 进程内重复 prompt 拒绝、保留审批单调时钟期限及到期失效、
  ACP/MCP 关闭时取消尚在传输的审批。连接关闭与宿主提交可能竞争，结果不明须查账，
  不撤销已提交决定。协议、传输及审批测试 21/21，类型检查、构建通过。
- `workers-native-1797775063434`（CLI 发起、确认和续派）与 `workers-native-1797775188452`
  （ACP stdio 发起隔离任务、退出、重新协商、确认后续派）各 10 组通过。两条路径均使用
  源码隐藏 Electron、隔离合成仓库与回环模拟模型，最终验收和重启后查询经原配对 CLI。
  本机 Step 工具改写 `shared.mjs`，内置浏览器刷新执行该模块，页面标题从 Before 变为 After。
  原 Validator 对获准模块执行 `node --check` 和 QuickJS 两条函数用例，核验模块与用例
  SHA-256，重启后回执一致。另走设置页核对公钥输入、确认重置、信任与恢复本机审批。
- 独立目录 `D:/DFSC Builds/workers-20261220-r15/package/win-unpacked`，同一基线加未提交改动。
  EXE SHA-256 `27969eb03cd8bdffa67e21b51b9afa49d8cbe4792962c4588a1f3a3da4a3e136`，
  app.asar SHA-256 `c11e347473a0affd66e7c03102a7d340e80794ec25dcafe75bcec55037d5f921`。
  `workers-r15-package` 隐藏未登录启动等三组通过；包内 ACP、MCP SDK、CLI 模拟执行器
  和包内受限 Runtime、QuickJS 模拟模型验证通过。独立包拒绝注入测试账户，不能将上述
  源码闭环当作目录包真实登录验收。未使用真实账户、第三方客户端、真实工程或日用配置。
- `workers-native-1797775285646/verification.json` 10 组通过，包含上述 ACP 主动派单、
  展开后审批设置截图 `native-retention.png`、ACP 获取挑战、模拟独立审批器签名、
  MCP 提交决定、CLI 篡改与重放拒绝、本机回退。仅限长期保留，不是外部人审服务实测。
  启用原生 RPC 的同范围串行回归 481/481，无跳过。包内预加载及 199 个渲染文件匹配。

### 三期 P/R：Windows r16（2026-12-20）

- `task-workspaces.test.ts` 的 `handoff projects` 启用原生 RPC 后定向通过。基线读取按
  Git 对象格式核对实际内容与清单中的 blob ID，不一致时预览和工具读取均拒绝。另覆盖
  已选文件审批后改写、未选修改回退到基线、未跟踪及忽略文件隔离。类型检查、构建及
  `git diff --check` 通过。481 项串行测试是 r15 的记录，本轮未全量重跑。
- `workers-native-1797775594479` 源码隐藏 Electron 10 组通过，受限 8 次、原生 4 次模拟请求。
  包含原 ACP 调用方重新确认、核验前端模块、重启后读回结果和跨协议长期保留审批。
- `D:/DFSC Builds/workers-20261220-r16/package/win-unpacked`，
  EXE SHA-256 `ca4005dfe1f1d45b1ff44bdf87c7b3cefd76c8f5f1374994e0bfb870590d0743`，
  app.asar SHA-256 `b9268263415d45f89ff86929ddf3b0ec80b52b6db35b1642fe11a2112d440f83`。
  `workers-r16-package` 三组通过，预加载及 199 个渲染文件匹配。包内 ACP/MCP/CLI
  模拟执行器和受限 Runtime 模拟模型检查通过。以该 EXE 运行 `verify-cross-session.mjs`
  通过：普通会话真实 RPC/SSE、引用、跨会话读写、忙时排队、审批与取消、中英文和窄窗。
  该脚本使用通用 `test-results/cross-session-*.png` 文件名。以上均未使用真实账号、
  第三方客户端或真实工程；未安装升级、发布或切换日用。
- 后续补测 r16：26 个测试文件启用 `DFSC_TEST_NATIVE_RPC=1` 串行通过 481/481，无跳过。
  `workers-r16-full-1797775829712` 源码隐藏 Electron 全流程 44 组通过，受限 50 次、原生
  4 次回环模拟请求，未启用外部 Codex。

### 三期 N/R：Windows r17（2026-12-20）

- 原生输入框在当前窗口按账户、任务、轮次和接管代次保存未发送内容及发送锁，离开活跃
  控制阶段时移除。受限私聊和交还摘要不使用这个缓存。类型检查、构建及 `git diff --check` 通过。
- `workers-native-1797776293187` 源码隐藏 Electron 12 组通过，受限 8 次、原生 4 次模拟请求。
  切回普通输入框后不含私密文字和附件，返回原任务两者均恢复且无推理。对隔离预览页面
  使用 Electron `capturePage` 和合成粘贴事件，本机模拟视觉模型收到图片，受限请求不含
  图片数据 URI。未调用系统剪贴板，未验证真实模型的视觉能力。原 ACP 重新确认、测试、
  跨重启核查及跨协议保留审批均通过。
- `D:/DFSC Builds/workers-20261220-r17/package/win-unpacked`，
  EXE SHA-256 `77f09e79811af8195f3d583cf3c91b374ac7f4fddbaf3723dc104cef9c91c6f2`，
  app.asar SHA-256 `46bf598f2f6d3b88da2511080f2502398d83077405c6b93008d2713b2c198ea4`。
  `workers-r17-package` 未登录启动等三组通过，预加载与 199 个渲染文件匹配。
  包内 ACP、MCP SDK、CLI 模拟执行器和受限 Runtime 模拟模型通过。未进行三期真实账户、
  第三方客户端、真实工程或安装升级试验。二期 g13 的授权和证据不用于三期。

## 四期 Windows r18 · 2026-12-20

- `pnpm typecheck`、`pnpm build`、串行定向回归 490/490 通过。开发中间版
  `workers-full-1797780255422` 隐藏 Electron 44 组通过；最后的设置刷新、指令状态与
  草稿切换修改后单独复测下列用例，未将中间版 44 组算成最终包验收。
- `verify-global-instructions.mjs` 隐藏 Electron + 本机 HTTP 模拟：个人文件和 override、
  项目规则、通用和百工分离、手选 CI 仅在 A 重启及冷恢复后出现，B 和独立会话不继承；
  编辑不中断运行，冲突、明暗、窄窗、键盘和英文通过。
- `workers-native-1797780979110/verification.json` 13 组，受限 8 次、原生 4 次模拟请求。
  区分通用、个人、百工和 validator 标记。草稿附件切换、取消不推理，确认后立即离开再返回、
  不可信引用、排队、720 双主题与减少动效、终端预览、内置浏览器改动验收、选取 Diff、
  重启、ACP 确认与重新测试、拒绝重复请求及跨协议审批通过。
- `D:/DFSC Builds/workers-20261220-r18/package/win-unpacked`，EXE SHA-256
  `b7c663892129652263e89a3d8b44d6d1026c83f020772c6829f3d2c8666d0f8c`，app.asar SHA-256
  `a6f8f5df304f0eb940cc7c0719fa5be32788b2738cd318942ec011cd084a5be7`。
  `workers-r18-package/verification.json` 三组未登录启动、拒绝和重启通过，预加载及
  199 个渲染文件匹配。包内 ACP、MCP SDK、CLI 模拟执行器与受限 SDK 模拟模型验证通过。
- 未单独实测非隔离工作区从新输入框直接进入受限私聊、已审批自定义预设的完整 UI 绑定。
  未新开真实账户、第三方客户端、真实工程试运行或安装升级；不沿用旧试验许可。

## 五期 S–Y · Windows x64 · 2026-12-21

- r18 人工反馈：接手确认过多、写入审批被裁、缺少原生选择器。真实操作转向外部浏览器，
  不算内置验收成功。未复用先前试验的账号、连接或任务。
- `pnpm typecheck`、`pnpm build`、`git diff --check` 通过。串行回归 502/502（含真实
  本机 Step RPC、模拟服务、模型切换和旧型号拒发、权限切换与拒绝提权、队列、崩溃、
  重启及私聊检查点篡改拒绝）。后补预览越权与中断审批失效测试，该文件复测 13/13。
- `workers-native-1797784995547` 曾在停机切换时误报读失败，调整过渡态后
  `workers-native-1797785164569` 13 组通过。`workers-full-1797785164661` 44 组通过，
  包括旧协议、受限私聊、转换、存储、重派及外部隔离。这是最终样式调整前的完整回归。
- `workers-native-1797785632670` 14 组通过，包含真实菜单与权限往返、重启后原窗口
  仍能读取私聊文字，外部结果不含私聊。r19 包内普通 Coding 全局指令隐藏复测通过，
  结果在该目录下 `test-results/global-instructions-results.json`。截图发现模型面板左侧
  被裁，r20 调整位置和宽度，追加边界断言。保留 r19，不切换日用。
- `D:/DFSC Builds/workers-20261221-r20/package/win-unpacked`，EXE SHA-256
  `30daf3cf95c111ff6cee61cb78bfc1cb312413b4f11731c5378537b24ade3ad2`，app.asar SHA-256
  `2ffc191a514d5769cb30320c05814c78567069d8d65b0a6bf64922fb10c30ce3`。
  `workers-r20-package/verification.json` 未登录、配对拒绝与重启三组通过；
  主进程、预加载及 199 个渲染文件比对通过。包内 ACP stdio、MCP SDK、CLI 模拟执行器，
  受限 Step SDK 模拟模型、QuickJS 4/4 及取消、撤权、工具边界通过。
- r20 对应开发构建 `workers-native-1797785834251/verification.json` 14 组通过（受限 8 次、
  原生 6 次模拟请求）。单次回车、切页、附件、排队、权限往返、模型菜单边界、720 明暗、
  键盘与减少动效、终端启动开发服务、模型工具调用 `desktop_open_preview`、地址审批、
  独立标签页、写入审批、刷新前后页面、自动停止和核对、恢复编辑、只交还一项、原调用方
  确认后检查同一文件的语法与两项 QuickJS 用例、重启后本机可读与对外隔离。
  截图见同目录 `native-model.png`、`native-approval.png`、`native-review.png`、`native-returned.png`。
- 未验证真实模型自主选择浏览器、第三方客户端、安装升级或其他平台。未动日用和旧试验。
  本机浏览器提供页面展示，不提供完整自动化操作；权限和模型选择在接手后空闲时开放。

## 原生接管右栏 · Windows x64 r21 · 2026-12-21

- `pnpm typecheck`、`pnpm build`、`git diff --check` 通过。首轮串行测试覆盖百工、
  外部连接、会话、终端、文件、旁问、右栏与仓库。增补旧代次、读取中失效、越界路径和
  复位保留插件位置后，`worker-native`、`right-rail-preferences` 定向 12/12。
- `Desktop/test-results/workers-native-1797787182606` 首轮 16 组通过；
  `workers-native-1797787515713/verification.json` 最终开发构建 16 组通过。
  模拟服务收到受限 8 次、本机主线 6 次、独立旁问 1 次。浏览工具不启动额外推理。
  真实本机 RPC 和 Git 工作树；隐藏 Electron 切页、单次回车、排队、模型菜单、权限、
  审批、终端、内置浏览器预览、修改、刷新、停止与选择交还。原调用方确认后重新检查
  `shared.mjs` 的语法与两项 QuickJS 用例，重启后外部结果不含私聊和未选文件。
- `native-summary.png`、`native-context.png`、`native-file.png`、`native-diff.png`：
  1640 宽停靠、720 窄窗明暗与减少动效、CDP 拖入真实工作树文件、Escape 回焦、
  旁问切面板保留、工作树补丁展开。列表读取和工具拒绝旧代次通过；未用真实运行的
  后台子代理测试停止，未验证物理拖放或真实账户。普通旁问 Chromium 验证
  `workers-r21-btw-1797787763674` 和包内普通 Coding 全局指令隐藏回归通过。
- `D:/DFSC Builds/workers-20261221-r21/package/win-unpacked`，EXE SHA-256
  `0c99398eff3199c5deb68cd21ca6eb08cc46e2c3bb97dca398ece0c84c5f13b0`，app.asar SHA-256
  `7481880005d823763cbd9e3f73969c9195f6d38563d9930f5ccf95dc00b32c80`。
  `workers-r21-package/verification.json` 3 组通过；主进程、预加载、199 个渲染文件
  比对通过。包内 ACP stdio、MCP SDK、CLI 模拟执行器、受限 SDK 模拟模型、QuickJS
  4/4、取消与撤权通过。未接真实客户端，未切换日用、安装升级或验证其他平台。
- `workers-full-1797787515705/verification.json` 完整隐藏回归 46 组通过，含旧协议、
  受限私聊、单向转换、历史与存储、撤权、返工、后台派工和接管交还。与 16 组有重叠。
  `workers-r21-file/interaction-8d0efdde-6a6c-4434-85cf-ad86178b9218/result.json`
  包内普通文件预览通过，覆盖拖入、多标签、会话隔离、键盘和缩放。使用 CDP 输入，
  不代表资源管理器物理拖放实测。

### r22：协作信息迁入原生窗口标题栏

- Windows 隔离模拟。类型检查、构建通过。`workers-r22-package` 校验独立目录包
  `workers-20261221-r22` 的文件、无配对后台请求、隐藏启动、重启和拒绝配对。
  不涉及真实账户、第三方派工、日用切换、安装升级或其他平台。
- `workers-native-1797790339299` 的 `native-private.png` 和 `native-{light,dark}-720.png`
  检查接手后单行标题、窄窗降级、按钮 no-drag 和至少 48px 拖动间隔。未实测物理拖窗。
- `workers-native-1797790339299/verification.json` 17 组、`workers-full-1797790339291/verification.json`
  46 组通过（有重叠）。外部运行态见后者同目录 `worker-live-conversation.png`。
  包内普通会话及指令回归通过，见前者同目录 `test-results/global-instructions-results.json`。

### r23：首发选择、听写、审批和控制台断管

- r22 人工试验退出日志：Electron `replyWithError` 通过 `console.error` 写入失效管道，
  `EPIPE` 未捕获。仅对主进程标准输出和标准错误的断管做保护，不吞 RPC、PTY 或其他异常。
  未定位触发日志的原始 IPC，也没有证据表明清空终端本身会退出。
- Windows 隐藏模拟：`workers-full-1797792580347` 48 组（修复二次权限弹窗前，Ask 路径）。
  `workers-native-1797792580238` 在仅本会话授权后复现上游两项选择，未通过。
  修复后 `workers-native-1797793067909` 19 组、`workers-take-1797793067909` 20 组通过，
  两组有重叠。覆盖直接发送、先接手切换模型再首发、完全访问一次授权后实际打开回环预览、
  回到 Ask 后稍后处理再审批、点击清空后同 PID 继续输入、交还、重启。
- 类型检查、构建、六个相关单测文件 216 通过、3 跳过。包含模拟标准流断管、
  ASR 所有者变化丢弃迟到响应、同轮用户停止和跨轮确认失效。听写按钮已查，
  未实测麦克风或真实 ASR。`workers-r23-package` 独立目录包冒烟通过。
  未重派真实任务、切换日用、安装升级或验证其他平台。

### r24：首次配对

- `workers-pair-1797830694675`：隐藏 Electron 模拟账号。未选目录不能直接提交；选 Codex 和单个项目默认只读、通用模板，取消确认后连接数为零。单项目切换修复、只读和隔离权限；高级设置折叠后保留请求上限、目录申请、回收摘要，确认后核对连接。720/1280、明暗、窄窗减少动效、焦点边界和长路径检查通过。
- 类型检查、构建通过。`workers-r24-package` 独立 Windows 目录包验证未配对后台退出、未登录拒绝配对及重启。未试用真实账号、第三方接入或安装升级，不切换日用。

## 已有会话、进度与产物 · Windows x64 源码

- 旧日用版的真实试用分两条链路。向已有会话发送的一轮返回 `failed`，旧回执不足以确认原因，未重发。
  另一次独立只读派工返回单文件 HTML，摘要在 16000 字符处截断，完整流仍可读。浏览器复现首次操作报错后，
  原 Worker 返工一次；核对补丁、桌面及触屏交互、计时和重开后验收，运行资源确认释放。
  这次试用不证明新版本的原会话链路通过了真实模型验证。
- 新源码使用固定 v030 Runtime、隔离测试配置、模拟服务和隐藏 Electron。`verify-workers-electron.mjs --existing-only`
  覆盖默认拒绝、目录替换、重启、三种协议探测、后台发话不切前台、同键重试、跨轮干预、取消和撤权。
  验证本机审批拒绝不落盘、允许后产物与提交内容一致，以及长度截断后可以重新检查并开始新一轮。
- 图片和分块文件到达模拟模型，消息正文不带暂存路径。重启后通过原键读取代码块，传输脚本校验摘要并拒绝覆盖已有目标。
  `session-sender.png`、`session-sidebar-live.png`、`session-local-approval.png` 为本机测试截图。
  另检查流光的跨帧位置变化、减少动效关闭动画、本机插话后移除外部标识。
- `--direct-only` 3 组、`--native-only` 19 组通过；普通回归中 4 项需 `DFSC_TEST_NATIVE_RPC=1`，
  另在隔离 Windows Runtime 下执行 `worker-native.test.ts`，5 项通过（含 1 项重叠）。
  这些检查不覆盖真实第三方客户端新版互操作、macOS、安装升级或日用切换。

### 2026-12-27：并行任务、原会话和长回答回放

- Windows x64 源码、v030 Runtime、隔离档案及模拟模型。`verify-workers-electron.mjs` 51 组通过。
  四单同时运行，乱序批查只返回状态；取消其中一单，其余三单仍运行。
  `verify-worker-existing-electron.mjs` 独立运行 15 组通过。撤销原生会话授权后，
  普通聊天结果拒绝读取；独立只读任务仍可通过 MCP 回放自己的长回答，不增加模型请求、不覆盖本地文件、不代验收。
- `worker-tasks.test.ts` 覆盖跨页 Unicode、工具事件、旧轮次、错序、终态、摘要和散列不符。
  两项 Chromium 组件检查纳入跨平台 `interface`，两项隐藏 Electron 检查分开纳入 Windows `runtime`。
  本机通过类型检查和 CI 清单测试；这不是托管 CI 或 macOS 原生验收结果。
- 本地未发布的 Windows 目录包基于 `3395c3c3` 及未提交变更，Runtime 补丁树 `92e63ff4`。
  `verify-worker-package.mjs` 核对主进程、preload、202 个渲染资源及无账号启动、重启；
  常驻模式隔离验证确认中断一侧不会中断另一侧。包内 `dfsc.cjs` 通过 ACP 取消、接手与交还，
  MCP SDK 与 CLI 跨入口查询、返工、验收。使用模拟执行器，不是外部模型实测。
- 另用包内客户端、临时配对、三个受限运行进程和模拟服务联调。批查同时包含原会话、独立任务和不存在的任务；
  本机 CLI 与 MCP 传输脚本恢复的 19414 字符回答逐字节一致。模拟原会话覆盖截图、分块文件、待审批、
  原键找回、本机干预后拒绝自动续发及核对产物。未连接日用账号，未重放旧指令，未验证真实模型的新会话链路。

### 2026-12-27：原会话插话、续话复核与用量缺报

- Windows x64，固定 v030 Runtime、隔离档案、模拟模型。隐藏 Electron 主流程 51 组、原会话 15 组通过。
  实际按回车插话，核对消息只投递一次、旧版本不能续发、停止后经复核另发新指令时本机排队仍然有效。
  另测仅发话授权：不暴露结果、历史或上下文量级。旧 CLI 拒绝带 `reviewedKey` 的请求，未送达宿主；
  新 CLI 在核对最近一轮后只送达一条新指令。复核不是扩大授权。
- 模拟服务配合实际 Step SDK，核对请求启用用量回报、顶层或单一候选回报、缺报和续派。
  流式单测复现分块换行和 `[DONE]` 早于连接关闭；补测异常和重复回报，确认原因只记一次、传输内容不变。
  Chromium 组件检查覆盖中英文、键盘与悬停、缺报原因、部分用量及旧回执；另查窄栏明暗主题和换行后的焦点框。
  最后的提示排版与异常回报分类调整复跑了组件、单测和 SDK 检查，未重跑全部隐藏窗口流程。
- 相关单测 480 项，常规运行 476 通过，4 项需显式开启原生 RPC；隔离执行 `worker-native.test.ts` 5 项通过（含 1 项重叠）。
  另一次旧日用版真实只读试单首轮产出经独立核对后验收，确认释放。旧回执 `reported/requests = 0/1`，
  不足以确定缺报原因或费用，未为统计重发。新版未验证真实服务、第三方客户端、其他平台或日用升级。

### 2026-12-27：真实只读试单与 Step 累计用量

- 在重启后的 Windows 本地目录包上，经已配对的独立只读 Worker 进行一次真实试单。
  模型仅根据题面设计时间窗口边界测试。10 组期望值逐组穷举 25,001 个合法起点，全部正确，
  检出 8 种预置错误中的 7 种。宿主记录 1 次请求、57.066 秒、零读文件、零列目录、未截断；
  验收并确认释放，沿用默认保留策略。`reported/requests = 0/1`，`usageGaps.ambiguous = 1`。
  未保存原始上游流，无法区分累计快照与其他冲突，未追补旧回执或为取用量追加派工。
- 后续源码修复与上述目录包分开验证。[Step 官方流式示例](https://platform.stepfun.com/docs/zh/api-reference/chat/chat-completion-create)
  中的顶层用量会随生成更新。回放两个示例的 JSON 事件，4 帧与 26 帧分别只计最终输入/输出
  `83/150`、`90/24`，按字节、17 字节、512 字节和整段输入结果一致。自定义渠道仍拒绝多份回报。
- `worker-model.test.ts` 覆盖占位全零、结束后汇总、重复最终值、数值回退、身份或候选混杂、
  流未完成、迟到的 EOF 及代理透传；`verify-worker-runtime.ts` 在隔离档案中用包内 SDK 和模拟服务
  验证累计用量只结算一次、切换自定义模型、缺报和配额。未把这项源码修复切换到日用包，
  未验证修复后真实服务的用量，也不从回报推算实际费用。
