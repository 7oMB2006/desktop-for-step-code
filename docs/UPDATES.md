# GitHub 版本检查

## 当前使用方式

[v1.0.0](https://github.com/7oMB2006/desktop-for-step-code/releases/tag/v1.0.0) 同时发布 Windows x64 NSIS 和 macOS Apple Silicon 安装包，两端均提供更新元数据。入口为「设置 → 关于」：查看 Desktop 版本及 Step Code 源码基线、手动检查更新、修改通道或关闭自动检查。

- 默认通道包含正式版和预览版，也可选择仅正式版。两端使用各自的更新清单条目和安装包格式，不会下载另一个平台的安装包。目前单平台正式版的筛选存在下文所述的限制。
- 符合条件的安装版可在应用内主动下载、查看进度、取消或重试；下载完成后由用户确认「重启并安装」。不静默下载、安装或重启；忙碌状态需要先处理。
- Windows 使用相应 Release 的 `latest.yml` 和 EXE；Mac 使用 `mac-update.json` 和 ARM64 ZIP。元数据及下载内容须通过完整性校验，但校验和不是签名。Windows 安装器未签名，Mac 应用未使用 Developer ID 签名或公证。
- 未带更新器的老版本、不符合应用内安装条件的构建或缺少对应更新元数据时，从 [Releases 列表](https://github.com/7oMB2006/desktop-for-step-code/releases)选择带本平台安装包的最新正式版并手动升级。Mac 原位更新要求可写的应用位置；磁盘映像、App Translocation 等情形改用手动覆盖。不要先卸载或删除应用资料。

## 平台错峰与更新清单

- 正常使用静态清单时，Windows 先发而未附 Mac ZIP，Mac 继续使用最近一个提供本平台安装包的合格版本；同版 Mac 附件补齐并刷新清单后，该版本才会进入 Mac 的更新选择。
- **待实现**：普通 macOS 单平台正式版目前可能被 Windows 选为「有新版，但无安装包」。后续应在比较版本前识别发布目标，区分「不面向此平台」与「面向此平台但漏传附件」，而不是一律略过所有缺包版本。GitHub 的 `Latest` 和目前 README 的下载入口均为仓库级，分平台下载入口也需另行补齐。
- 错峰补包后，核对新增的安装包和更新元数据，手动运行 **Publish Update Manifest**。在公开的 `update-feed/latest.json` 中分别核对 Windows `channels` 与 Mac `platforms.darwin`：正式及预览通道各自应指向预期的 tag，安装包地址和应用内下载能力应与附件一致。检查未补包的平台未被错误推进。仅追加附件不保证工作流自动运行。

## 实现与历史验收

以下保留各阶段的实现与验收记录；其中的版本、候选状态和旧界面入口只适用于当时构建。

### macOS 0.6.0 候选记录

macOS Apple Silicon 新增应用内检查、自动检查开关、通道、下载进度、取消/重试和确认重启安装。
采用独立 ARM64 ZIP 与 `mac-update.json`，固定 Release 路径并校验大小、SHA-512、bundle ID、
版本、架构及解压路径。替换预检先于运行时关闭；新应用启动确认前保留旧包，启动失败尝试回退。
用户资料不在应用包中，升级不迁移或清除登录、会话、设置。

目前无 Developer ID 签名或公证。安装保留 Gatekeeper 隔离标记，使用 LaunchServices 启动；
可能仍需系统安全确认。磁盘映像、App Translocation 和不可写目录不能原位替换。
已有 0.5.0-macos.1 不含此更新器，首次升级仍需手动安装。
共享版本使用 `0.6.0`；Mac 独立实验包递增 `-macos.N`。发布时必须上传 `mac-update.json`，并使用平台独立校验文件名，见 [双平台草稿交接](releases/v0.6.0-macos-preparation.zh-CN.md)。
静态清单保留 Windows `channels`，增加 `platforms.darwin`，互不提示其他平台的专属发布。
详见 [macOS 构建、发布与限制](MACOS.md)。以下 Windows 开发说明及历史验收继续保留。

### Windows 应用内更新开发记录

安装版新增应用内全量下载、下载进度、取消与重试，以及显式确认后的重启安装。
当前已发布的 v0.4.0 仍使用浏览器下载，不会自行获得这段新增逻辑。
本地 fixture 验收不等于安装器生命周期验收；覆盖升级要求见[发布与验收](RELEASE.md)，云电脑只是隔离环境的选项之一。

- 仅 Windows x64 NSIS 安装版启用应用内更新。开发模式、解压运行版、
  或未提供更新元数据的旧发布保留浏览器下载入口。
- 检查仍使用固定仓库的公开静态清单，保留正式/预览通道与现有通知入口。
  下载锁定已选版本的 Release 目录，不使用浮动的 `latest/download` 决定安装目标。
- 使用 `electron-updater` 的 NSIS 全量下载和更新安装流程。不开启自动下载、
  普通退出时自动安装、自动降级或差量下载。下载期间可继续使用应用。
- 下载前验证 `latest.yml` 中的版本、唯一安装包名称、大小及 SHA-512。
  下载后和安装前再次核对安装包大小、路径与 SHA-512。更新流只允许官方
  GitHub/Release 附件域名的 HTTPS 请求，并隔离 Cookie 与授权头。
- 当前公开包尚未代码签名。SHA-512 用于完整性验证，不证明发布者身份，
  不防御发布仓库或元数据被攻破；后续签名证书与签名发布流水线需单独落实。
- 点击“重启并安装”仍需确认。运行任务、待审批、排队消息、终端及共享设置
  操作阻止安装，不自动结束这些任务。确认对话框提醒检查所有会话中的未发送
  草稿和附件；本版尚不持久化这些草稿。登录、历史和设置不应因升级而清除。
- 安装器使用 `--updated` 升级标记和当前安装目录。现有卸载凭据清理宏
  通过 `${isUpdated}` 排除升级；不要改成先卸载再安装。
- 下载缓存仅位于 Desktop `userData/app-updates/download-cache`。
  当前版本达到安装标记中的目标版本后，在成功的初始快照请求或下一次下载前
  清理对应升级缓存。旧版启动保留缓存；拒绝清理链接/重定向的缓存目录。
  不删除用户下载目录、历史本地构建、账号资料或会话。
- 失败可以重试，手动发布页入口始终保留。没有自动回滚承诺；下载与校验
  失败不会卸载旧版，真实安装失败恢复需在云电脑验证。

#### 发布附件

新构建生成固定命名的 `Desktop.for.Step.Code.Setup.<version>.exe` 与
`latest.yml`。必须把两者及既有的 `SHA256SUMS.txt` 等附件一起上传到同一个
Release，不能在生成元数据后改名或替换安装包。校验 `latest.yml` 的版本、
文件名、字节数和 SHA-512 与最终安装包完全一致，再刷新 `update-feed`。
公开清单只在这个 Release 同时存在有效的安装包与 `latest.yml` 附件时广告
应用内下载能力；缺失元数据不借用其他版本的文件。

#### 本地验收

`tests/update-installer.test.ts` 覆盖目标锁定、并发、取消、重试、通道变化、
安装前校验、忙碌拦截与成功启动后的受控清理。
`node scripts/verify-update-installer.mjs` 使用真实前端组件和模拟更新状态，
覆盖进度、取消/重试、准备就绪、安装拦截、失败和窄视窗截图；不执行安装器。
`node scripts/verify-native-update-download.mjs` 在隔离 Electron fixture 中替换
网络传输目标，使用实际 NSIS 更新库解析元数据、下载文件和验证哈希，
覆盖错误元数据、损坏包、取消及重新下载；不执行安装器，也不证明 GitHub
生产网络和代码签名链路已经验收。
`corepack pnpm exec tsx scripts/check-update-package.mjs <包目录>` 校验本地最终
安装包与 `latest.yml` 的版本、文件名、大小和 SHA-512。
既有 `verify-app-updates.mjs` 继续验收更新检查和旧版本手动下载。

以下为早期 Windows 发布版的使用说明（含后续补记的「关于」页入口）；浏览器下载描述不适用于当前支持应用内更新的安装版：

- 设置 → 关于：上方显示 Desktop 版本和随包提供的 Step Code 源码基线，下方保留手动检查更新、版本说明和发布页，不挤占通用设置。
- Windows x64 打包版默认在启动后 10 秒检查，此后每 6 小时检查；可以关闭自动检查。开发模式和隔离验收不会自动访问网络。
- 默认通道包括正式版与预览版，因为首版 `v0.1.0` 被标为 GitHub Pre-release。可以选择仅正式版，选择会持久保存。
- 发现新版时，左栏底部工具行右侧显示独立的「更新」按钮；点击进入关于页，不创建会话、不打断任务。设置齿轮不显示更新角标，也不因更新改变打开位置。已确认的更新提示不会因后台复查或临时断网消失，成功检查确认没有更高版本后才清除。
- “下载安装包”交给系统浏览器下载官方 Release 附件；**不自动下载到客户端，不静默安装，不自动重启**。安装前结束运行中的任务。
- 没有 Windows 安装包时仍显示新版，但不提供下载按钮。不把旧安装包冒充为最新版本。
- GitHub 的断网、超时、限流和响应异常保留为失败状态，不视为“没有更新”。限流期间遵守重试时间；发布页仍可打开。
- 不访问 Step 账户凭据，不修改上游 runtime，不使用本机 GitHub 登录或 Token；检查过程仅请求公开发布信息。

## 比较与请求

客户端优先读取固定仓库 `update-feed` 分支的静态 `latest.json`：

`https://raw.githubusercontent.com/7oMB2006/desktop-for-step-code/update-feed/latest.json`

清单包含 schema 版本、仓库身份、生成时间、正式版及包含预览的通道头；客户端严格验证版本/tag、通道、官方发布地址和安装包地址。**客户端不再调用 `api.github.com`，也不带 GitHub 凭据。** 静态文件仍可能遇到网络故障或站点限制，并非保证 GitHub 永远可用。

仅当清单返回 404（尚未部署）时，默认通道读取官方 `releases.atom` 订阅作为临时发现途径。它只能覆盖近期发布，不能确认 GitHub 的 Pre-release 标记或附件列表，因此页面明确显示“近期发布中未发现更高版本”，不伪造通道身份或安装包。发现新版本时仍显示左下角提示并允许打开该版本发布页。正式版通道不拿 Atom 猜测状态，清单缺失时显示“正式版更新清单尚未发布”。无效清单、限流和其他失败不静默降级成成功。

使用 `semver` 比较版本，不按发布时间或字符串顺序猜测版本高低。同版本和更低版本不提示升级；构建元数据不构成升级。草稿、非版本 tag 及通道不接受的预览版本不参与比较。

每个响应上限 2 MiB，整个请求链超时 15 秒。并发检查共享请求，同一通道检查间隔至少 1 分钟，限流退避跨通道生效。请求重新验证网络缓存；切换通道或退出时取消旧请求，旧结果不能覆盖新通道。订阅使用 XML 解析器，拒绝语法错误、DTD、外部实体及其他仓库的链接，不执行其中的 HTML。

下载入口仅接受对应版本、对应仓库、已上传且尺寸合理的既定 NSIS 安装包名。附件地址必须是固定 GitHub 仓库的 HTTPS Release 下载路径，不允许外部域名、凭据、查询串或额外片段。前端不能提交任意下载 URL。

版本说明以受限 Markdown 展示，不执行 HTML，也不加载其中的远程图片或提供任意链接跳转。该检查不等于对安装包内容或签名的验证；当前公开安装包仍未签名。

## 同类实现调查

2026-10-08 阅读了下列一手文档及源码，没有复制界面或引入它们的更新控制器：

- [Electron 更新文档](https://github.com/electron/electron/blob/main/docs/tutorial/updates.md)：内置自动更新依赖平台专用 feed，不等于发现一个 `.exe` 就能更新。
- [OpenChamber 更新说明](https://github.com/openchamber/openchamber/blob/main/packages/docs/content/docs/updates.mdx)及 [检查控制器](https://github.com/openchamber/openchamber/blob/main/packages/electron/updater-check.mjs)：将检查结果、下载和用户确认安装分开。
- [OpenCode 更新控制器](https://github.com/anomalyco/opencode/blob/dev/packages/desktop/src/main/updater-controller.ts)：显式区分检查、下载、准备就绪和安装状态，并合并并发请求。
- [GitHub Releases API](https://docs.github.com/en/rest/releases/releases)：正式版与预览版的 API 语义不同。
- [Codex++ 更新服务](https://github.com/BigPizzaV3/CodexPlusPlus/blob/main/crates/codex-plus-core/src/update.rs)及[静态清单发布流程](https://github.com/BigPizzaV3/CodexPlusPlus/blob/main/.github/workflows/release-assets.yml)：把有凭据的发布阶段 API 查询与无凭据的客户端静态文件查询分开。
- [electron-updater GitHub Provider](https://github.com/electron-userland/electron-builder/blob/master/packages/electron-updater/src/providers/GitHubProvider.ts)：使用公开发布订阅作为发布信息来源。

本项目首版资产是手动上传的 NSIS `.exe` 和校验文件，没有 `latest.yml` 等自动更新 feed。本轮先建立检查/通知/官方下载安装入口，不切换打包技术、不替换已有 Release。若后续做客户端内下载或自动安装，需要单独规划校验、签名、更新元数据、失败恢复以及运行中任务保护。

## 清单发布

`.github/workflows/update-feed.yml` 在 Release 发布、撤回、编辑、删除及正式/预览状态变更时运行，也支持手动刷新。发布工作流仅检出 `main` 的脚本，不执行 Release tag 的代码；通过工作流自己的仓库令牌查询发布目录，生成并验证两类通道头，再以普通非强制 push 更新专用 `update-feed` 分支的 `latest.json`。不修改 `main`、安装包或其他 Release 附件。分支保护和仓库 Actions 权限可能阻止发布，需要维护者处理，不绕过。

首次启用须先合并这套代码到 `main`，然后手动执行一次 **Publish Update Manifest**。之后应在附件上传齐全后发布 Release；单独增删附件不保证触发 Release 事件，需手动刷新清单。生成器筛选草稿、非版本 tag，并保留最新版缺失安装包的真实状态；删除/降级为草稿的发布在下一次生成时移出。

本地只生成验证文件、不部署：

`corepack pnpm exec tsx scripts/generate-update-feed.mjs test-results/update-manifest-live.json`

这条维护命令使用本机 `gh` 授权；**不是客户端路径**，不会把凭据写入清单。工作流和静态清单的部署状态应另行核对，不以本地生成成功作为部署证据。

## 验收

- `corepack pnpm typecheck`
- `corepack pnpm exec tsx --test --test-concurrency=1 tests/*.test.ts`
- `corepack pnpm build`
- `node scripts/verify-app-updates.mjs`：本地 fixture，状态、可信链接、缺失安装包、失败与限流、明暗、窄窗、中英文、减少动态效果、偏好和重启。
- `node scripts/verify-app-update-source.mjs`：可选真实匿名 GitHub 检查，不纳入 CI、不下载可执行文件、不使用日用 profile。`--local-proxy` 仅在这次隔离验收显式使用本机临时代理，不改生产配置。
- 通用 Electron、左栏排序和账户设置回归。

截图保存在 `Desktop/test-results/app-updates-*.png`。fixture 中的 `0.2.0` 是隔离测试数据，不代表存在该公开版本。

### 第一版 API 预览结果（2026-10-08，已被静态方案取代）

类型检查、232 项单元/协议测试、构建、更新页面 fixture、通用 Electron、左栏排序和账户设置验收通过。版本更新移为独立设置页后，重新通过类型检查、11 项更新单测、构建和页面验收；最终打包版也通过更新页面、通用 Electron 和账户设置验收。验证了通用页不再包含更新区，以及“有更新”直接进入版本更新页。

- 安装包：`Desktop/release/github-updates-preview/Desktop for Step Code Setup 0.1.0.exe`
- 大小：156,743,898 字节；本次输出目录约 0.70 GiB，包含安装包与免安装体验目录。
- SHA256：`9f794c75553987b7d33433578a6dd375f516de7c110a756e224310a0941c170f`
- 未签名；仍为本地 `0.1.0` 预览，不替换公开首版、不代表新 Release。
- 包内 runtime 固定为 `519e4de4ed2162d3667be1821cb92ada6b884e5a` / Node `v24.15.0`；包含 semver 许可证。

真实匿名 Electron 请求在当前网络出口遭遇 GitHub API 限流，因此**真实匿名联网成功路径尚未通过**，不能将 fixture 通过当成实网通过。另用研究阶段的 GitHub 元数据验证了版本投影：公开 `v0.1.0` 被识别为预览版，其 Windows 安装包大小为 156,676,739 字节，仅正式版通道没有版本。该研究请求不属于产品检查流程，产品不会读取或注入本机 GitHub 凭据。

这一旧包未验证安装/卸载生命周期，没有下载或安装模拟新版；随后按用户要求更新了日用快捷方式。公开 Release 和已有应用进程未改动。历史包及误安装生成的根目录 `node_modules/` 未清理，不纳入提交。

### 静态清单版预览结果（2026-10-08）

类型检查、236 项单元/协议测试、生产构建通过。最终打包版通过更新页面 fixture、匿名真实联网、通用 Electron 和账户设置验收。覆盖静态清单身份/通道/官方附件校验、清单缺失后的 Atom 发现、正式版不猜测、后台复查失败保留提示、提示进入独立页面、偏好保存及重启、明暗/640px/英文/减少动态效果。

验收脚本对异步 checkbox 保存增加了完成等待，并在窄窗检查后恢复桌面尺寸再断言左栏提示可见；未弱化保存或可见性断言。真实联网的源码版及打包版均返回 `current` / `0.1.0` / `release-feed`，无需测试代理参数或 GitHub 凭据。静态生成器根据实际 Release 生成的本地验证文件为 `test-results/update-manifest-live.json`：正式版为 null，包含预览的通道为 `0.1.0`。发布工作流通过 YAML 校验，但尚未上云运行，静态清单尚未部署。

- 安装包：`Desktop/release/github-static-updates-preview/Desktop for Step Code Setup 0.1.0.exe`
- 大小：156,939,973 字节；输出目录 748,233,389 字节（约 0.70 GiB）。
- SHA256：`16ed83bcba762428d194652a00743f1c7acb9d7b87ccb7134908c9350574df56`
- Authenticode：`NotSigned`；本地版本仍是 `0.1.0`，不是新的公开 Release。
- 包内 runtime 仍为固定 `519e4de4ed2162d3667be1821cb92ada6b884e5a` / Node `v24.15.0`，包含 semver 与 xmldom 许可证。
- 桌面 `Desktop for Step Code.lnk` 已核验指向该目录的 `win-unpacked/Desktop for Step Code.exe`，工作目录及图标一起更新；旧包进程未中断。

证据：`test-results/app-updates-sidebar-badge.png` 为模拟新版的独立左下角提示，`test-results/app-updates-live-github.png` 为实际联网检查。没有安装/卸载新候选、没有下载安装模拟新版，没有创建 PR、发布静态分支或修改公开 Release。用户新增的 TODO 项和根目录生成产物保持原样。

### 软件内操作菜单版预览（2026-10-08，已被设置选择器取代）

更新通道已由浏览器原生 select 改为现有 AppMenu，复用自绘展开箭头、选中标记及三次方缓动。类型检查、生产构建和源码/打包版更新页面验收通过，覆盖鼠标选择、键盘打开与导航、Escape 焦点返回、点击外部关闭、640px 窄窗边界、减少动态效果及偏好重启保留；打包版账户设置与通用 Electron 回归通过。未修改更新源或上游 runtime。

- 历史体验包：`Desktop/release/github-updates-menu-preview/Desktop for Step Code Setup 0.1.0.exe`
- 大小：156,940,505 字节；输出目录 748,234,761 字节（约 0.70 GiB）。
- SHA256：`23b00f195d3adf833adf7c687184b5695f087904508ca8a61526aff2580f6922`
- Authenticode：`NotSigned`；本地版本仍为 `0.1.0`，未发布新 Release。
- 桌面 `Desktop for Step Code.lnk` 已改指向此包的 `win-unpacked/Desktop for Step Code.exe`，工作目录与图标同步更新。
- 菜单截图：`test-results/app-updates-channel-menu-light.png`、`test-results/app-updates-channel-menu-narrow.png`。

上一静态清单包仍有用户进程运行，未停止或删除；新包在独立目录生成。未创建 PR、推送或部署更新清单。

### 统一设置选择器预览（2026-10-08）

用户指出更新通道应与通用设置的会话排序一致，而非使用右对齐的操作菜单。已移除 AppMenu，直接复用通用设置使用的 `base-select` 与共享样式：等宽选择面板、选中底色、右侧勾选，无操作图标。没有修改共享选择器或其他设置项。

类型检查、生产构建、源码及打包版更新页验收通过。验证共享 appearance、选择面板宽度、键盘打开、Escape 焦点、外部点击关闭、窄窗选项可见、减少动态效果及通道保存/重启；打包版账户设置回归通过。

- 当前体验包：`Desktop/release/github-updates-settings-select-preview/Desktop for Step Code Setup 0.1.0.exe`
- 大小：156,940,214 字节；输出目录 748,233,378 字节（约 0.70 GiB）。
- SHA256：`54cbee1ff4282ebe23964ad1a1a34998efe9e0d4245e456245ba58ce155b38c9`
- Authenticode：`NotSigned`；本地版本仍为 `0.1.0`，未发布新 Release。
- 桌面快捷方式的目标、工作目录及图标已同步指向新体验包，参数为空。

原操作菜单包仍有用户进程运行，未覆盖、停止或删除。截图沿用 `test-results/app-updates-channel-menu-light.png` 与 `test-results/app-updates-channel-menu-narrow.png`，已重新生成。没有创建 PR、推送或部署。
