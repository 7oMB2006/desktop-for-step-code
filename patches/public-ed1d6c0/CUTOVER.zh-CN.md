# 默认运行时切换前清单：Windows 评估包 04

**当前状态：Windows x64 开发默认已切至 v030，Mac 与回退对照保留 v018。**
以下保留各阶段的验收记录。04 是可用于隔离回归的解包目录，不是可以接管日用资料的安装包。
先让新旧运行时各自可重建、可核对，再验证生产包的准入与恢复。不要把评估名称改成默认值，也不要把旧标记全填回去。

**后续进展：** [独立进程候选 `v030-candidate`](../v030-candidate/README.md) 已单独固定同一公开提交、
12 层补丁链和最终树。它比评估包少声明 `desktop-resident-executor-v1`，共 27 项。
Windows Job 辅助程序仍服务于独立 CLI 的后台任务，不代表启用共享常驻进程。
下方逐项对照中的 28 项声明属于原评估包 04。不同包的摘要与测试结果分别记录，不合并计数。

## Windows 必跑分组迁移

2026-12-23，Windows x64，Node 24.16.0，Desktop `5a171ce6` 含未提交改动。
[共享清单](../../scripts/ci-windows-upstream.json) 与旧工作流逐组比对一致。
同一驱动在两棵独立源码树上全量实跑，以下为本机报告，不是托管 CI 结果：

| 报告 | 文件 | 通过 | 条件跳过 | 失败 |
| --- | ---: | ---: | ---: | ---: |
| `matrix-v018-01/upstream.json` | 54 | 1086 | 6 | 0 |
| `matrix-v030-01/upstream.json` | 55 | 1153 | 8 | 0 |

两者均跳过 Linux 进程清理 3 项、模型压缩 2 项和 fd 1 项。仅新树允许另两项 MCP 平台跳过。
新树文件符号链接探针返回 `EPERM`。另在冲突的基线和源码环境变量下显式运行 v018 `native`，
`matrix-native-v018-01/upstream.json` 记录 33 项通过，不计入上表。

## Windows 源码准入与协议对照

2026-12-23，Windows x64，Node 24.16.0。Windows 工作流在暂存后执行 `build --ci-source`。
只有默认为 v030 时才校验并编入源码证明，主进程仅在非打包、隔离资料和后台或托管隔离 CI 下接受。
打包入口不读源码证明。已在启动边界测试中模拟通过和拒绝路径，并在临时选择器内验证正式身份
与演练身份不可互换。此处记录早期模拟；后续独立副本 `pin-01` 已实际启动，见下文。

按[协议对照命令](../v030/README.md#compare-staged-protocols)实跑 `ci-rollback-02/runtime`
和 `release-stage-01/runtime`。`protocol-v018-01/protocol.json`、`protocol-v030-01/protocol.json`
的测试名称和输入文件摘要一致。各 9 个文件、20 项通过，唯一跳过为 macOS 专属 StepPage。
覆盖 CLM、压缩设置、Cron 归属、执行结果、长会话、项目指令及 `/init` 撤销、斜杠命令、
StepPage 和摘要。运行前后整树摘要一致。演练未借用候选身份；不替代全量协议和安装测试。

`release-review-01/report.json`：既有 `release-dir-01` 演练包，独立后台资料，未设置
`DFSC_TEST_PUBLIC_EVALUATION`。澄清和 Plan 脚本通过正在运行的应用获取协议身份，两项均通过，
包括只读提问前的权限、修改计划重新读取、重启后批阅过期与重新提交。运行前后 EXE、ASAR
和运行时整树摘要均与原收据一致。该包早于本轮源码准入变更，不证明新主进程已完成原生验收。

## Windows 后台任务门禁

2026-12-23，Windows x64，Node 24.16.0。[门禁](../../scripts/ci-runtime-tasks.mjs)
分别使用候选包 `ci-package-02` 和演练暂存树 `release-stage-01` 的 Node、CLI，
本机报告 `tasks-candidate-01/tasks.json` 与 `tasks-release-02/tasks.json` 各 5 组、7 项通过，
无跳过。两者使用同一套测试，不累加。演练复跑时注入相反的 CLI、通知和崩溃模式环境变量，
子进程仍按显式场景运行。候选包前后复核 EXE、ASAR 和运行时整树，演练树前后复核整树。

- 无可信 Job 时可查日志、拒绝 Stop；两个服务各自自然退出，分别收到一次完成通知。
- 可信 Job 返回内存、CPU 和端口。停止指定任务不影响同会话及跨会话任务；旧请求不能停止
  新端口所有者。撤销隔离副本中的 Job 能力后，不再返回资源或允许停止。
- 分别中止测试 CLI 宿主和 Job 保活进程，均观察到所属后台进程退出。

已接入 Windows 协议步骤及手动候选工作流。默认 v018 时只核对旧对照身份，不计为新门禁通过。
这是独立 CLI 的本机 RPC 验收，不是托管 CI、正式安装包、共享 Resident 或 Mac 实测。

## Windows 独立进程与系统隔离

2026-12-23，`release-dir-02/process-isolation.json`：使用更新的 Desktop 主进程重新打包，
复用 `release-stage-01/runtime`，演练身份不变。两次后台启动分别覆盖重启和删除。
实测同工作区两个独立 RPC 宿主；取消和过期确认保留两棵命令树，确认后仅 A 的原宿主退出，
历史与草稿保留。删除 A 也保留 B 的原宿主，正常退出回收 B。回收站操作只在测试目录内模拟。
审批后、重启或删除后及退出后的当前用户桌面与开始菜单快捷方式、生产 AppUserModelId 关键值及
关联 Toast 激活注册项指纹与启动前一致。快照不排除检查点之间的瞬时写入。
两个 NSIS 入口已接入这组检查；正式身份的测试目录隔离只在启动边界测试中模拟验证。

## Windows 隔离副本实测默认 v030

2026-12-23，独立本地副本 `pin-01`，基于 `5a171ce6` 及本地集成改动。只在副本中将默认值改为
`v030`，保留 `v018` 回退。重新暂存时在上游构建前后验证 12 层补丁。未使用候选或演练标记。

- `pin-01/Desktop/test-results/background-desktop/{source,package}/results.json`：
  源码构建与 NSIS 解包程序各启动两次并验证第二实例，均显示 `v0.3.0`、`ed1d6c0`。
  Windows 分别采样 825、901 次，未观察到可见窗口或获取前台焦点。
- `pin-protocol-01/protocol.json`：九文件对照 20 项通过，仅跳过 Mac StepPage，与 v018 测试名一致。
  `pin-01/Desktop/test-results/runtime-tasks/tasks.json`：`--ci` 五组 7 项通过。
- `pin-nsis-01/package/installer-runtime.json`：本地 `2.0.0-preview.2` 安装器载荷与解包程序一致，
  独立 CLI 重启、删除、退出及系统隔离检查通过。启动复验后再次核对 EXE、ASAR、安装器和整树。
  三组证据对应运行时 SHA-256 `d3fc86372f7d7b6c544a9f6b401ece96098873079823e975bb055e403d651ab0`。
- 副本首轮暂存与打包测试共 83 通过、1 失败：`README.md` 仍指向 v018。后续复验见下节。
  测试夹具调整在打包后完成，未重打安装器。没有安装、升级或运行日用资料。

## Windows 构建说明与协议复验

Windows 中英文构建说明通过 `node scripts/ci-step-code.mjs all` 读取默认值，暂存使用 `--ci-default`。
切换时须同步两份 README、`patches/README.md`、`docs/RELEASE.md` 的 Windows 默认标注；
历史提交、回退入口及 Mac 1.0.0 构建说明不能替代该标注。开发树 v018 和隔离副本 v030
各通过 5 项文档测试，副本原失败项单独复测通过。仅在单次命令中将 Git 来源指向本地上游对象，
全新签出、应用及复核 12 层补丁，最终树为 `ae5bfddb`。不代表外网拉取验收。

首轮完整协议在 `clm-runtime.test.ts` 的 Plan 用例停止。测试临时工作区置于仓库内可复现，
置于仓库外通过；仓库内仅给该测试加 `--no-context-files` 后也通过。保留任务元数据断言和独立项目指令测试。
完成审查直接导入测试先核对控制器和依赖字节，再从构建该运行时的上游目录解析依赖；
端到端 RPC 仍用暂存包。`protocol-v018-02/protocol.json` 回退对照 20 通过，仅跳过 Mac StepPage。

`pin-all-01/diagnostics.json` 记录独立副本的全量诊断。仓库外隔离资料，使用 `runProtocol`
按顺序逐文件运行，记录失败后继续。384 个文件与开发树逐字节一致，运行时整树仍为 `d3fc8637`。
逐份 TAP 共 4351 项，首次诊断 4284 通过、3 失败、64 跳过。两个失败文件的原 TAP 保留：

- `plugin-snapshot-races.test.ts` 的虚拟上游缺少 `readStepConfig`，补齐缺失配置文件的 ENOENT 路径，
  核对读取位置及传给插件列表的配置。`pin-recheck-01` 复跑 12 项通过。
- `steppage-errors.test.ts` 仍匹配旧 `residentPreview` 条件，改为同时检查预览和正式包测试资料
  均走 `isolatedPreview`，不读取个人 StepPage。`pin-recheck-01` 复跑 3 项通过。

以复测替换两个文件后合计 4287 通过、64 条件跳过、0 失败、0 取消。跳过涉及指定样本、
专用运行时、平台及文件系统能力等；不计为通过。不是标准 CI 单轮成功记录，不覆盖安装升级。

## Windows 默认切换前复核

开发树 v018 与隔离副本 v030 各通过暂存和打包测试 84 项。副本使用同提交的模拟旧目录，
`releaseRehearsal` 和 `patchedTree` 均在写入前被拒绝，原清单未变。普通 v030 的 Hooks 与 Cron
探针复用安装器的运行时校验，解包程序还须匹配 ASAR 证明，不接受混合预览标记。

使用原 `pin-nsis-01` 解包程序、后台模式和隔离测试资料，分次验收：

- `release-probes-JGDEac/verify-cron-v018-upgrade.log`：旧任务、按会话恢复、不同调度方式、
  重启后仅原会话被唤醒一次通过。首次临时环境启动退出，改用候选探针的目录布局后通过，未确定首次退出原因。
- 同轮 Hooks 在 Windows `VirtualAlloc failed` 后中断。独立复跑
  `release-probes-KRgl0W/hooks/verification.json` 17 项通过。两次成功探针前后均核对
  EXE、ASAR 和运行时整树与安装器回执一致。未重新构建或执行安装器。

CI 签出在读取平台清单前拒绝已存在目录；新目录以独占方式创建。本机在副本注入相反的
`DESKTOP_RUNTIME_BASELINE=v018`，仅允许本地 Git 协议，仍签出 `ed1d6c0`。
两棵树均通过文档和签出测试 6 项，包含源码构建、任务检查与进程隔离接线反例。未实跑 Ubuntu。

## Windows 默认 v030 单轮完整协议

2026-12-23，Windows x64，Node 24.16.0，隔离副本 `pin-01`。本机 `full-protocol-tjS9Ui/summary.json`
记录一次 `runProtocol` 默认完整清单运行，串行、首错即停，未指定文件或延长超时。
384 个文件全部成功，`complete: true`。逐份 TAP 汇总 4351 项：4287 通过、64 跳过，
失败、取消和待办均为 0。与 `pin-all-01` 对照，跳过项逐文件名称一致。未拼接复测结果。

`inputs.json` 和 `verified.json` 对应本轮输入与汇总。运行前后 384 个测试文件和两个驱动
均与开发树逐字节一致；暂存运行时整树与 `pin-nsis-01` 回执一致（`d3fc8637`）。
各文件累计约 29 分钟，最长 `plugin-skeleton-native.test.ts` 约 256 秒，单文件上限 300 秒。
本轮没有重建安装器，也不替代托管 CI 或安装升级测试。

## Windows x64 开发分支切换后复验

`feat/upstream-v030`，`5a171ce6` 加本地改动，Node 24.16.0。仅 Windows x64 默认为 `v030`。
从隔离上游 `ed1d6c0a` 在构建前后复核 12 层补丁，最终树 `ae5bfddb`。重新暂存的运行时整树
SHA-256 为 `f1cc1b6c670680c0c9cc9f7b27ab24b3a4b34a5c20aa57e892bf51c7e62fee24`，
与下列任务及安装器报告一致。与 `pin-01` 相比，`step/` 逐字节一致，清单、五个辅助程序和五个打包脚本不同。

- 类型检查通过。CI 脚本测试 85 通过、1 跳过；平台选择用模拟进程属性测试，不代表原生跨平台验收。
- `Desktop/test-results/protocol/summary.json`：`node ../scripts/ci-protocol.mjs` 单轮 384 文件成功，
  4287 通过、64 跳过、0 失败或取消。跳过名单与 `full-protocol-tjS9Ui` 一致。直接导入用例通过
  `DFSC_TEST_INTERACTIONS_SOURCE` 读构建该运行时的外置上游。`promoted-rollback-01` 的 v018 对照
  与对应九文件的输入和用例名一致，双方各 20 通过，1 个 Mac 专属跳过。
- `Desktop/test-results/runtime-tasks/tasks.json`：`--ci` 五组 7 项全过，包含宿主和保活进程退出。
- `promoted-build-XNYf4V`：源码版及解包程序各启动两次并验证第二实例，均显示 `v0.3.0`。
  分别采样 840、796 次，未观察到可见或前台窗口。交互开发另验本地 Vite 响应和编译证明，
  在启动 Electron 前使用替身；未实测可见开发窗口。
- `verified/package/installer-runtime.json`：本地 `2.0.0-preview.2` NSIS 载荷、独立 CLI 重启、删除、
  退出与系统隔离检查通过。安装器 SHA-256 `a47fef9971152efec787aab183b4f20b1ef68322180847fc59f17d74737e5241`。
  `release-probes-ChrHGD`：同一解包程序 Hooks 17 项及 Cron 重启唤醒通过，前后复核 EXE、ASAR 与整树。
  此验收记录在打包之后补写。

未执行安装器或升级日用资料。托管 CI、[Mac 原生交接](../v030/MACOS-HANDOFF.zh-CN.md)
与正式发布验收仍须单独完成。

## Windows 正式身份与安装器载荷复验

2026-12-23，Windows x64，Node 24.16.0，Desktop `5a171ce6` 含未提交改动。默认仍是 `v018`。
以下是两份不同产物，不能合并为一次 v030 安装器验收：

- [正式身份演练](../v030/README.md)：`release-stage-01/runtime` 从公开源码重建，构建前后复核 12 层补丁树。
  `release-dir-01/package-integrity.json` 记录 `runtimeRelease` 与 ASAR 绑定。`hidden-01/results.json`
  记录两次后台启动、关于页 `v0.3.0-rehearsal` 和短提交，944 次采样没有可见或前台窗口。
  同包 `--restart --legacy` 实测两个独立 CLI，取消重启和失效确认保留两棵进程树，确认只重启 A，
  正常退出回收 B，开始菜单、桌面快捷方式和通知注册未变。演练运行时整树 SHA-256：
  `a22e7dad81ea30c2b2e4e6a594c5d813e8451e0d2633e12f84f2e29eec7f7310`。
- `release-nsis-01/package/installer-runtime.json`：通过验收打包入口，用普通 v018 `ci-rollback-02` 构建 NSIS。
  实际解包复核内嵌主程序、ASAR 和完整运行时；`update-package-check.json` 验证 `latest.yml` 尺寸及 SHA-512。
  安装 EXE 共 161,071,416 字节，SHA-256：`8b18b86ce288f4db105f00b629d8e902fa6b149370971cd3dee9ace5ccc1cf5b`。
  未运行安装器，未执行 `pnpm package` 整条命令；两条入口共享同一个 NSIS 构建及复核函数。

上述早期两份产物均不证明 `v030` 常规准入。真正切换前仍需复核最终构建、正常资料路径、
更新通道和安装版升级；不能改写演练标记或复用候选证明。

## Windows 默认入口与回退复验

2026-12-23，Windows x64，Node 24.16.0，Desktop `5a171ce6` 含未提交改动。`ci-package-02`
更新了主进程和关于页的候选身份判断，包内运行时与 `ci-package-01` 相同。仅复验以下两组：

- `acceptance-2XBY1A/acceptance.json`：两次后台启动，808 次采样未发现可见或前台窗口。
  关于页显示 `v0.3.0-candidate` 和短提交，接口返回完整 `ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239`。
  冻结资料往返、三个 worker、独立进程重启与退出通过。
- `comparison-6SqOuP/comparison.json`：普通 v018 与候选各通过相同的 10 项协议检查，无跳过。

`--rollback-v018` 在环境选择候选时仍生成普通 v018。`ci-rollback-02` 与 `01` 的 CLI、SDK 相同，
但 Hook Job、读写 worker 三个 EXE 及清单不同，因此重新固定整树摘要。正式安装器的打包前检查
接受该对照、拒绝候选。未为 02 运行全部四组或 Hooks/Cron 专项，无 `cutover.json` 或 `probes.json`。

```text
EXE: 318e3207174d0ee7f6f08cf08b96239e99498b5d42571492ac27a6bc77a30120
ASAR: b7dcad2e80abcd27367df51d1e0f95478fbdd3e646206dc4d8182ac9ab21b997
runtime: e1e5fd009dbb57b9b887640a15652258ee027d9634f4f1d618b7d4fbb8527fb0
v018 control: 48509a2f64d5eae75fbe88bec4244a96c440be1d84500867fd03ab37d0ddcff1
```

## Windows 上游测试

2026-12-23，在最终 12 层补丁树上，按 [Windows 必跑清单](../../.github/workflows/windows-integration.yml)
的 8 组 54 个文件逐项映射。53 个沿用原路径，`desktop-ultra.test.ts` 改由 coding-agent 和 providers
两份 `max-thinking.test.ts` 覆盖，另查构建后的显式 `ultra: null`。本地 `ci-upstream-01` 和
最终入口 `ci-upstream-02/upstream.json` 两轮文件、通过数和跳过项一致，补丁树与 `ci-package-01` 相符：
55 个文件均被收集，1,153 项通过、0 失败、8 跳过。跳过项为 Linux 进程清理 3 项、非 Windows
的 MCP 安装引导 2 项、需真实凭据的摘要 2 项和缺少 `fd` 的路径匹配 1 项。不是完整 PR CI。

另跑未改动的 `agent-core` 全套（`agent-core-Gw0fnP/results.json`）：592 通过、1 平台跳过、
9 失败，与第 10 层一致。6 项在创建符号链接时返回 `EPERM`；两项直接比较 Git Bash `$PWD`
与 Windows 路径；一项给 `NODE_OPTIONS` 传入未加引号的含空格预加载路径，Node 只收到首段。
[独立诊断](../v030-candidate/windows-harness.mjs)验证加引号后的真实子进程加载、调试参数过滤、
两处工作目录中的相对文件读取，以及目录联接下的元数据、技能发现和并发编辑。
这些结果不抵销原始失败；真实文件软链接仍需有创建权限的隔离环境验收。

## Windows 双基线演练

2026-12-23，Windows x64，Node 24.16.0。使用本机 Git 对象分别重建普通 v018 与 `v030-candidate`，
Desktop 基于 `5a171ce6`，含未提交改动。未从远端拉取或运行 GitHub Actions。
外置 `ci-package-01` 的 `package-integrity.json` 记录包身份，[演练入口](../v030-candidate/README.md#windows-rehearsal)
生成的 `cutover.json` 绑定旧版对照、候选树及以下四组已复核报告：

- `acceptance-PaOoE4`：两次隐藏启动，650 次采样未见可见或前台窗口；独立进程重启与退出、worker、冻结资料往返。
- `comparison-3IvsY6`：新旧各通过相同的 10 项协议检查，无跳过。
- `features-j0JDWe`：5 个工具加载和重复推理检测场景通过。
- `regression-AZJ6nb`：13 项整包回归全部通过。

同一份包的 `probes.json`（`probes-ailqHg`）另记两项专项。Hooks 17 项通过；Cron 验证了
旧任务不会自动启用、按原会话恢复、固定间隔和指定时间调度。授权及提前唤醒均未请求模型，
重启后仅唤醒到期任务所属的会话 B，到点只发出一次本地模拟请求，未切换前台会话或串写会话 A。
每项专项前后均核对 EXE、ASAR 和运行时摘要。

```text
EXE: 71ced7fbb102c148213efb922be8c26e9493aa02d17d2a51eb47fbb6daa403af
ASAR: 74390dce04995955f5c113ef22313f01475e9f7dc3e4bbc5ed23e99001a190e6
runtime: e1e5fd009dbb57b9b887640a15652258ee027d9634f4f1d618b7d4fbb8527fb0
v018 control: 61d317ca53c8876e37afcb447d74e3dbb7a48d6ab8ba6f19325cf4d1ba6d28a0
```

回退只验证了在原路径恢复冻结的升级前副本，再重开升级后副本。未验证安装器升级或降级，
未切换默认基线。正式 Windows 安装器入口仍只接受普通 v018。

## 独立候选 01 的验证记录

2026-12-23，Windows x64，Node 24.16.0。与评估包 04 同一 Desktop 基础提交和上游补丁树，含未提交改动。
本次 `candidate-package-01` 中的四个目录可按[复核命令](../v030-candidate/README.md#recheck-saved-evidence)
依次传给 `--audit`。已复核包、运行时、旧版对照及报告一致性。

| 目录 | 覆盖 |
| --- | --- |
| `acceptance-isVRSb` | 隐藏启动两次，565 次采样未见可见或前台窗口；独立进程重启与退出、worker 和冻结资料往返 |
| `comparison-B0m7Cz` | v018 与候选各通过相同的 10 项，无跳过。覆盖长会话、整理设置、执行结果、摘要和 Cron 归属 |
| `features-gfaRAZ` | 默认、显式开启、持续进展、按需加载、JSON 覆盖共 5 个场景，见文末 |
| `regression-K9SXov` | 13 项顺序执行，全部通过并复核包。首轮 `regression-ZetTwN` 在计划审阅截图超时，换用已有隐藏窗口捕获后整轮重跑，未拼接结果 |

```text
EXE: a98992d58323135e9812633ba69c626b307565218a90ac5647d42cb9b0f5aa04
ASAR: 1202087d353a134ae4ab1b92f3075c953a9e7925d5ebd2e540586591fa491254
runtime: 3a00225992a0e784d154e9d367664ed05e2bdd85a9533dfb645c0e680585fb37
v018 control: f847b33b34c899752f70b291f112740c223f6cd22c93929851d4df3a50cab2ca
```

另以同一包内运行时做了 6 项诊断（`rpc-diagnostics-tWOsk9`）：两类模拟账户的 MCP 父子进程凭据隔离，
独立 CLI 任务隔离和端口复用、缺少 Job 能力时拒绝控制、宿主退出和保活进程退出。诊断不计入上述四组报告。
尚未切默认基线、运行正式 CI、验证真实账户、安装版升级或 macOS。

## 原评估包 04 的证据范围

2026-12-23，Windows x64，Node 24.16.0。下列值标识这一次实测，不是以后构建必须产出相同 EXE 的要求。

```text
Desktop base: 5a171ce60c352315f31d19ce296c10c679c1e567 (含未提交改动，见 source-receipt.json)
v018: 5309624e5deff3d8fee031f0853fe7e07bc68801
public source: ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239
patched tree: ae5bfddbd2d4e349bd9364ca3aee109a0d0cc1f2
exeSha256: 1ba7faaf0c8bc1598da28145b7abaea3af4651d9edd10cec1598b591511d8d9f
appAsarSha256: 0f5b75174589bc065af34d205ad269716c29a981fa74b480fddbf5a34d409eee
runtimeTreeSha256: 123e599acd66c4e57e80d9c652748150190f511450e3377a22d249017985b781
```

从 `Desktop/` 执行 `node --import tsx ../patches/public-ed1d6c0/audit-cutover.mjs` 核对表中 ID、归属层和声明状态。
追加受信任的评估输出根目录绝对路径，可再核对实际 EXE、ASAR、运行时目录、包内标记、补丁与源文件清单。
换包后摘要不符应重新评估证据。命令只读，不重跑测试，不认证发行来源，也不授予发布资格。

| 证据 | 实际覆盖 | 不代表 |
| --- | --- | --- |
| 核心 | `acceptance-zdsmHQ/acceptance.json`：两次隐藏启动、单实例、两种进程路由重启与退出、真实 worker、冻结资料恢复。658 次采样未见可见或前台测试窗口 | 日用启动、真实登录、安装器升级 |
| 包 | `regression-kiGNnC/report.json`：13 项顺序执行，完整结束并复核包。下表用 `verify-*.mjs` 的短名 | 所有 Electron 操作或两种模式全覆盖 |
| 协议 | `evaluation-summary.json`：44 个选定文件，526 通过、2 个平台跳过、0 失败。下表用 `*.test.ts` 的短名。协议运行时副本与包内摘要相符 | 所有用例均启动 EXE，或通过了完整 CI |
| 分层 | [分层记录和复跑命令](README.md#evidence-and-limits)，含早期树、临时 manifest、上游源码测试 | 04 包已复跑。各轮有重复，不累加 |
| 源码 | 补丁或调用点可定位，但这里没有给该子行为认定独立实测结果 | 功能已经对用户开放 |

## 逐项对照

分母是 [v018 共享清单](../v018/manifest.json) 的 42 项，不含 Windows Resident 覆盖层或 Darwin 专项。
`both` 表示两边都声明（24），`old` 表示只有旧清单声明（18），`new` 表示相对旧共享清单新增（4）。
候选共 28 项。`old` 中没有一项被当前 [Electron 主进程](../../Desktop/electron/main.ts) 直接按该 ID 开关；
仍要检查 RPC、启动参数、运行时返回值和打包断言。反过来，`both` 也不保证服务就绪。最后一列是后续验收重点，不是已知故障数。

| ID | 归属层 | 声明 | 已有证据 | 还要核对 |
| --- | --- | --- | --- | --- |
| `windows-build` | foundation | old | 核心：含空格路径构建、包可启动 | 干净提交重放 12 层，检查正式包原生资源 |
| `desktop-auth-exports` | foundation | old | 分层：两区 Plan/API、UID、Passport 刷新模拟 | 包内管理进程登录、刷新失败与退出；真实账户另验 |
| `desktop-memory-auth` | foundation | old | 分层：凭据投影、拒绝错误输入、磁盘哨兵 | 重启、切号、退出后不回读个人 CLI 凭据 |
| `desktop-mcp-credential-isolation` | foundation | old | 协议：`mcp-credentials-runtime`；分层：后代进程 | 两种模式下显式配置仍可用，隐式凭据不外泄 |
| `desktop-summary-rpc` | sessionHooks | old | 协议：`summary-runtime`，活动分支与服务目录 | 普通窗口调用 `get_desktop_summary`，切分支不改历史 |
| `desktop-hooks-bridge` | sessionHooks | both | 分层：改写、拒绝、取消、延迟工具；协议：`hook-runtime-service`；双基线各 17 项 | 真实审批及失效授权；模拟宿主不等于真实插件 |
| `desktop-async-startup` | asyncStartup | both | 协议：`runtime-startup`，发现期与清理失败 | 主进程真实参数、跨代迟到响应及停止后重开 |
| `desktop-auto-resume-origin` | asyncStartup | old | 分层：JSONL 重放保留来源，同文用户消息仍为用户 | 重开验证；Mac 包检查还要求此 ID |
| `subagent-child-env` | delegation | old | 分层：`verify-child-auth.mjs`，子进程消费快照、拒绝错路径 | 真实父子进程换账户时不继承父会话令牌 |
| `desktop-workflow-role` | delegation | old | 分层：双父会话 Workflow 审批与越界写拒绝 | 普通调用方无授权面时拒绝，不跨父会话批准 |
| `desktop-subagent-session-privacy` | delegation | old | 分层：私有历史、同级隔离、清除父会话 | 搜索、重开及导出不暴露其他子会话 |
| `desktop-subagent-redaction` | delegation | both | 协议：`background-runtime`，敏感输出与状态 | 实际通知、日志和恢复后的历史继续脱敏 |
| `desktop-subagent-role-models` | delegation | both | 分层：错误提供方或推理强度阻止发送 | 设置保存、重开、模型下架时不静默改路由 |
| `desktop-custom-subagents` | delegation | both | 源码：角色发现、定义读写与主进程开关 | 项目与个人定义重名、变更后重新解析 |
| `desktop-subagent-display-names` | delegation | both | 源码：显示名规范化、别名映射 | 同名和改名不改变实际调用身份 |
| `desktop-subagent-model-only` | delegation | both | 分层：仅设模型不附加推理强度 | 保存、重开、继承时保持未设置状态 |
| `desktop-plugin-subagent-authority` | delegation | both | 分层：插件角色授权夹具 | 独立安装、撤销；不得走不支持的 Resident |
| `desktop-background-reply` | delegation | both | 协议：`background-runtime`，`agent_send` 恢复 | 过期回复和错会话回复不能唤醒任务 |
| `desktop-cron-state` | tasks | both | 核心：暂停状态；包：`cron-transcript-electron` 记录显示 | 区分历史展示与实时调度，重开不误触发 |
| `desktop-cron-management` | tasks | old | 协议：`cron-owner-runtime`，`desktop_cron` 增删改查 | 旧名称不是编辑开关，核对新旧数据可见范围 |
| `desktop-cron-recovery` | tasks | both | 协议：`cron-owner-runtime`，审批前不执行、拒绝重复恢复 | 应用重启进入待确认态，不自动重放未知结果 |
| `desktop-cron-management-beta` | tasks | both | 协议：`cron-owner-runtime`，修改后旧 revision 失效 | 主进程实际编辑入口及并发修改冲突 |
| `desktop-cron-recovery-guard` | tasks | both | 协议：`cron-owner-runtime`，错误修订和会话被拒 | `automaticBefore` 时间边界及恢复途中崩溃 |
| `desktop-cron-session-ownership-v1` | tasks | both | 核心：冻结资料；协议：`cron-owner-runtime` 跨会话隔离 | 保留项目、会话 ID、文件三者绑定；不启用旧 scope 分支 |
| `desktop-background-lifecycle` | tasks | old | 协议：`background-command-runtime`，切换和分叉 | 重启退出后查真实 PID，不误伤其他会话 |
| `desktop-background-control` | tasks | old | 分层：定向停止；包：`runtime-tasks-ui` 取消确认 | 包内确认停止并检查同级和其他会话仍存活 |
| `desktop-background-command-state` | tasks | both | 包：`runtime-tasks-ui`，运行中命令、日志与配置版本 | 退出回执归原任务，区分未知状态与已退出 |
| `desktop-plan-review` | interactions | old | 包：`plan-review`；分层：审批与计划确认分离 | 正常 worker 参数、旧答案、切换分支、计划被修改 |
| `desktop-clarification-beta` | interactions | old | 包：`question-review`；分层：跨会话、取消 | 后台转前台后只有对应请求能结算 |
| `desktop-btw` | interactions | old | 协议：`btw-runtime`，临时流与独立取消 | 实际入口取消不终止主任务，重开不入历史 |
| `desktop-template-input` | interactions | old | 协议：`template-input-runtime`，来源、队列、重开 | 输入、搜索、撤销不泄漏内部展开文本 |
| `desktop-completion-review` | interactions | old | 协议：`completion-review-runtime`，只复核一次 | 主 worker 的 `desktopCompletionReview === 1` 与取消、排队 |
| `desktop-session-import` | storage | old | 包：`session-import`、`import-large-electron`、`session-attachments` | Mac 包要求该 ID；原生 CLI 附件转换与图形 Move 另验 |
| `desktop-usage-recency` | usage | both | 核心：`verify-usage-worker`；分层：近期优先及扫描上限 | 大历史、缓存失效、旧记录重新可见 |
| `desktop-usage-ledger` | usage | both | 核心：usage、SQLite；分层：717 token 对账 | 导入不重复计量，切号后归属不变；非真实账单 |
| `desktop-ultra-effort` | models | both | 分层：自定义模型 opt-in、降档、预算边界 | 实际模型支持范围和重开后的档位 |
| `desktop-gemini-api` | models | both | 分层：兼容接口签名、结束原因及重放 | 真实服务另验，不等同于原生 Google API |
| `desktop-web-search` | web | both | 分层：专用代理、渐进发现、停用后旧调用失效 | 包内路由、凭据撤销和取消，非真实联网结果 |
| `desktop-web-takeover` | web | both | 协议：`web-remote-takeover-runtime` 精确停止与答题 | 双会话过期停止不能取消下一轮；真机另验 |
| `desktop-plugin-management` | pluginBridge | both | 协议：`capabilities`；同树 `--contracts` 安装、保护删除 | 独立包升级及失败恢复，不将内置标记视为授权 |
| `desktop-plugin-host-launch` | pluginBridge | both | 包：`plugin-host-authorization-electron`、`plugin-host-settings-electron` | 主机就绪、授权失效、需托管时走独立进程 |
| `desktop-plugin-mcp-reload` | pluginBridge | both | 包：`plugin-reload-electron`；同树私有 stdio 替换 | 目标待批准调用、旧进程退出；不外推到托管热更 |
| `desktop-resident-executor-v1` | resident | new | 核心：共享 PID、独立 Job、重启；旧版本也有可选覆盖层 | 能力声明不等于日用许可；拒绝预览误入日用 |
| `desktop-background-task-rpc-v1` | tasks | new | 包：`runtime-tasks-ui`；分层：任务 RPC | 真实列表、日志与停止的所有者一致 |
| `desktop-task-resources-v1` | tasks | new | 分层：CPU、内存、端口；04 有采样程序摘要 | 正式打包保留 helper，缺失或不可信时不误报 |
| `desktop-cli-task-jobs-v1` | tasks | new | 分层：CLI Job 与保活进程丢失；核心：进程重启 | Windows 实测失去宿主、端口复用及独立任务退出 |

## 切换顺序

1. **独立候选身份已建立，正式安装包另验。** [选择器](../../Desktop/scripts/runtime-baseline.mjs) 要求显式选择 Windows x64 评估或独立候选。
   [暂存](../../Desktop/scripts/stage-runtime.mjs) 保护默认目录，候选需使用全新外置目录，校验提交、锁文件、补丁、源文件及最终树。
   解包验收入口区分 `evaluationOnly` 和 `runtimeCandidate`，拒绝混用，核对原生程序摘要。
   [正式 NSIS 命令](../../Desktop/package.json) 和[验收打包器](../../Desktop/scripts/package-verification.mjs)的安装器入口
   共用[准入检查](../../Desktop/scripts/release-runtime.mjs)，只放行当前 Windows 默认基线。核对提交、源文件、能力、Node、
   辅助程序与安装器内嵌载荷，拒绝评估、候选和 Resident 混入。已预备 Windows v030 独立进程策略，
   只在编译默认值与正式绑定一致时允许正常启动；演练绑定始终只允许隔离后台启动。
   旧 [Windows 任务候选脚本](../../Desktop/scripts/package-windows-task-candidate.mjs) 固定另一份运行时，不能复用其证明。
2. **分别验证进程模式。** [主进程](../../Desktop/electron/main.ts) 分别检查 `dfscRuntimeEvaluation` 和 `dfscRuntimeCandidate`；
   丢失绑定不能进入日用。独立候选目前仅允许后台验收、隔离资料和独立进程。
   Resident 另验许可、双会话、故障和退出，不默认扩大权限。
   子代理 Ask 需要显式绑定，普通调用方没有开启。跨目录、显式子代理计费（含 `null`）、插件角色、OAuth、
   托管 sidecar、受管 StepPage 安装须走独立进程。按真实 PID 和执行结果验收，不能把回退当作 Resident 通过。
3. **让 CI 真正构建目标树。** [CI 获取脚本](../../scripts/ci-step-code.mjs) 使用选择器提供的补丁入口；
   [手动演练](../../.github/workflows/runtime-v030-candidate.yml) 分开获取 v018 和 `v030-candidate`。
   [旧公开候选](../../.github/workflows/public-step-code-candidate.yml) 仍验 `public-e1f1f19`；
   它和 [Windows 专项](../../.github/workflows/windows-integration.yml) 的旧对照已显式固定，不跟随默认提交。
   Windows 必跑组与两种演练已共用清单。v018 保留 `test/desktop-ultra.test.ts`；新树分别跑
   coding-agent 和 providers 的 `test/max-thinking.test.ts`，并单测 `ultra: null`，避免多路径 Vitest 命令静默漏测。
   Windows 和 macOS 普通暂存使用 `--ci-default`，Hooks 和 Cron 默认核对普通补丁及源文件摘要，
   另可显式验证后台候选包。[集成版本显示](../../Desktop/electron/app-build-info.ts) 已区分同提交的候选和评估。
   正式切换仍需实测正式身份与辅助程序准入，同步[文档检查](../../scripts/ci-docs.mjs)、暂存测试及正式 CI 清单。
   用同一冻结提交和候选树跑完整要求项，审查跳过原因。`plugin-skeleton-native` 诊断耗时 296 秒，未启用
   [300 秒整文件限制](../../scripts/ci-protocol.mjs)。第 10 层扩大测试的 9 项失败已在目标树复现，
   见 [Windows 上游测试](#windows-上游测试)，不能靠放宽断言消除。
4. **安装与恢复分开验。** 在专用测试环境，从上一公开稳定版用最终同一份 NSIS 原位升级，核对版本、运行时、
   测试账户状态、旧会话读写与搜索、图片、设置、暂停 Cron 和更新通道。仅检查文件存在的
   [残留测试](../../Desktop/scripts/verify-residue.mjs) 不够，普通[卸载会删除凭据](../../Desktop/build/uninstall-credentials.nsh)。
   04 的 [CLI/admin 恢复](README.md#runtime-recovery-passed) 已验证冻结副本，不是安装版回退。
   升级前冻结资料及项目 `.stepcode`；回退时保留升级后的独立副本，只让旧版在原绝对路径读取恢复出的升级前副本，
   核对旧记录前缀与备份摘要，再重开新副本确认新增内容仍在。不得用旧版写入已迁移资料。
5. **交接 Mac 原生验收。** `desktop-darwin-process-tree` 是 v018 平台追加项，不在上表。
   [Mac 包验证](../../Desktop/scripts/verify-macos-package.mjs) 还断言自动续跑来源和会话导入两个 `old` ID。
   需由 Mac 侧确认真实行为、声明及进程树退出（同组、脱组、无关进程不受影响），验证独立进程正向和显式 Resident 拒绝。
   不阻塞 Windows 侧继续开发；共享运行时钉点按[发布规则](../../docs/RELEASE.md#发布方式)双端联调后同发。

## 与 0.3.0 公告的关系

- 这是公开源码同步点，不是官方发行二进制等价证明。独立候选 01 的[包内 RPC 探针](../v030-candidate/verify-features.mjs)
  验证默认首轮提供 `cron_list`；`[tools] tool_search_mode = "local"` 时首轮不提供它，保留 `read_file`，
  通过 `LocalToolSearch` 找到后由 `DeferredToolCall` 调用成功。该模拟环境首轮工具定义从 28 项变为 27 项，
  不是 token 节省量，也不代表 Desktop 已有设置入口或 TUI 卡片。
- 同一探针用四轮相同的合成推理片段和等价的交替读路径隔离跨轮判断。默认四次读取完成；
  `[tools] repeat_reasoning_guard = true` 或显式 JSON 配置 `tools.repeatReasoningGuard = true` 时，
  第四轮收到提醒，在第四次读取前以 `repeated_reasoning_no_progress` 停止。开启检测且每次读取都有新结果时，
  第四轮仍有提醒，但任务完成。显式 `STEPCODE_CONFIG_PATH` 会改用 JSON 设置，不要用它验证默认 TOML 路径。
- [刷新探针](verify.mjs) 用合成账户检查 Passport `RefreshToken` 路由和重定向策略。真实账户、服务商、费用均未验。
- ACP 由百工独立负责，不改其协议、产品入口或子智能体接入，也不把它计入这里的契约通过数。
