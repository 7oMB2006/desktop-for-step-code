# Model Services Windows 预览验收记录

2026-12-18。对应 [七项决策](MODEL_SERVICES_ADR.md)。仅供共同验收，不是发布记录。
分支 `feat/plugin-consent-storage`，基线 `5c82a61a` 加本地改动。正式版本下限未定；
已测试的是含此扩展的 **1.0.5 Model Services 预览版**，不能按版本号推断普通 1.0.5 支持它。
宿主功能需要客户端更新；使用新声明和 SDK 的插件还需要作者更新包。
接口边界见 [前端 SDK](PLUGIN_FRONTEND_CAPABILITIES.md) 与 [宿主契约](PLUGIN_HOST_CONTRACT.md)。

## 账号 V2 整合复测（2026-12-19）

本地 `169a1ef3` 加整合修复，Windows 目录包 `1.1.0-preview.2`，不是正式支持版本下限。
包目录 `D:/Desktop For Step Code/Desktop/release/model-services-20261219-account-v2-01`。
EXE SHA-256 `0e36b203019397a393d1b8bc565e00a3a94ddf55c52cba2a523ae21c62f42983`，
app.asar SHA-256 `6eb1434c496ec5323227d17befb027451f874651ed1cc8fc600d0fa4844fd703`。

类型检查、构建通过。Node 24.15.0 全量复测（并发 6）4,133 通过、55 跳过、0 失败、0 取消；
日志 `D:/DFSC Builds/model-services-20261219-account-v2-01.tap`。本地 CI 策略与清单 72 通过、1 跳过。
独立插件输入沿用下方两个分发包。后台真包报告 `D:/DFSC Builds/dfsc-model-services-cQch84/verification.json`
共 45 条检查记录，包含非默认模型、首轮恢复、跨重启缓存与拒绝、独立 SDK 模型池选择、
Catalyst 四项绑定、MCP 单独授权、预算与即时撤权。账号、推理、语音和弹窗选择为模拟，
未验证真实决策端点、计费、安装升级或 macOS。决策状态分支另由协议测试覆盖。

## 源码复测（2026-12-18，未打包）

同一基线加本地改动，包含新增 Decisions 适配。TypeScript、源码构建和
`git diff --check` 通过。Node 24.15.0 全量 4,064 通过、52 跳过、0 失败、0 取消，266.9 秒。
后台隔离 Electron 29 项通过，报告 `D:/DFSC Builds/dfsc-model-services-bxjAOj/verification.json`
（`synthetic: true`，`packaged: false`）。覆盖恢复草稿不外发、切换会话取消补全、
插件跟随模型池和固定成员、StepAudio 与 Catalyst 独立 MCP 授权、重启后预算与即时撤权。

已对照官方文档核对 Jev 与 OpenAI Decisions 的 Choice 请求和响应结构。
协议测试使用模拟响应，未验证真实账号、第三方端点兼容性、筛选质量或 1.2 秒内的完成率。
以下目录包、指纹和测试结果仅对应早期预览，不包含本次新增适配。

## 早期预览包验收对象

- 预览根目录：`D:/Desktop For Step Code/Desktop/release/model-services-20261218-r1`。
  `package/win-unpacked` 为目录包，不是覆盖安装测试。保留 `source-receipt.json` 和 `package-integrity.json`。
  请勿直接双击使用日用数据。自动验收只在独立测试目录运行。
- `Desktop for Step Code.exe` SHA-256：`3be6370535d0aaa752ce88d518440553c3ddfa52018d7f3374d1d1a5a788bd27`。
- `resources/app.asar` SHA-256：`b86fd63291540d05291d498d27d7510566c73f69f67eefb39af931478d3a65e2`。
- StepAudio：作者库 `7oMB2006/dfsc-stepaudio`，`bc633fc` 加本地适配，0.4.5。
  安装源指纹 `f2a0825e7388bc69e60f24d23a4e2f25f9941f18d0734b3782aa246066932b10`。
- Catalyst：作者库 `7oMB2006/Catalyst`，`78831eb` 加既有工作区改动和本地适配。
  使用独立生成的 `local2` 分发目录，非旧的仓库内构建副本。
  安装源指纹 `17084fdc781a2f1921251cefea0c9fdb883ab540e63514d81d2ec9991bf62991`。

## 自动化结果

首选证据：`D:/DFSC Builds/dfsc-model-services-lG4Bl8/verification.json`，同包最终复测 25 项检查通过。
同目录 `routing-jev.png`、`permissions-light.png` 与 `permissions-dark.png` 在结束测试窗口过渡动画后捕获。
1200 px 浅色和 840 px 深色窗口内，预算输入框均获得焦点，距最近裁剪边界 20 px。

| 层次 | 实测范围 |
| --- | --- |
| Desktop | TypeScript 通过。Node 24 全量 4,043 通过、52 跳过、0 失败，411.5 秒；日志 `D:/DFSC Builds/model-services-20261218-r4.tap`。后续管理入口和撤权变更后另跑 11 个相关测试文件，281 通过、0 跳过，非第二次全量。 |
| 路由与旧协议 | 标题兼容、固定选择与跟随、凭据轮换失效、共享关闭、草稿目的地授权、分类关闭零请求、模拟 Jev 否定/异常/超时；旧绑定保留待重选，不完整或混合核心组拒绝生效。 |
| 授权与存储 | 身份、调用来源、安装与指纹隔离；一次性并发、撤权屏障、预算预留、UTC 换日、跨分区和超限拒绝。预算是上限，不是账单；无可靠单价时不支持金额额度，不能计量的受限请求拒绝执行。 |
| 作者库 | StepAudio 37 项通过；Catalyst 类型检查及 14 项通过。三库 `git diff --check` 通过。 |
| Windows 目录包 | `D:/DFSC Builds/dfsc-model-services-Mbh7O0/verification.json` 通过。真实 Electron、安装流程、WebUI 和 MCP 连接；模拟账户、模型、确认框选择和静音 WAV。 |
| 同包扩展复测 | `D:/DFSC Builds/dfsc-model-services-7yawM3/verification.json` 通过。切换到第二个真实测试会话时取消在途请求，释放迟到结果后新草稿仍为空。独立包通过 `dfsc-auxiliary` 另行申请 `model.text`，取得模拟回复。选择 Jev 后空密钥不可保存，未提交密钥。 |

在目标工作树的 `Desktop` 目录复测，每次生成新的隔离目录：

```powershell
node scripts/verify-model-services.mjs `
  'D:/Desktop For Step Code/Desktop/release/model-services-20261218-r1/package/win-unpacked/Desktop for Step Code.exe' `
  'D:/tmp/dfsc-stepaudio-release-task-e518989afee8/plugins/dfsc-stepaudio' `
  'D:/DFSC Builds/model-services-catalyst-20261218-local2/plugins/catalyst' `
  'D:/DFSC Builds'
```

脚本创建本地市场及两个独立 SDK 测试包。验证受限页面、独立授权、跨包隔离、存储冲突和配额；
更新保留偏好但不继承无法核验的授权，卸载重装两者均不恢复。未使用第三方线上市场。
`runs[].unexpected` 是模拟器以 403 拦截的请求主机名，设置与详情页曾尝试访问
`api.stepfun.com` 和 `api.github.com`，没有向它们转发这些请求。

- 输入：历史匹配不发模型请求，Esc 丢弃、Tab 仅填入，命令菜单优先；模拟组词事件、未授权草稿拒绝、模拟对话结束后预测、移动光标取消并拒收迟到结果。
- StepAudio：打开不主动读音色，显式刷新后依次点击 20 个试听按钮，模拟合成 20 次、只出现一次 TTS 授权请求；重启保留 WAV 偏好和授权，预算耗尽和撤权后不再转发。
- Catalyst：WebUI 提交四项核心能力，宿主暂停、切回原生再选宿主时 WebUI 同步，拒绝旧版本写入；保留独立配置，重启前显示待生效。重启后两款插件 MCP 均连接，能力仍须单独授权，不复用前端同意。

## 共同验收

1. 另开隔离预览，先核对包指纹和插件来源。核对浅深主题、窄窗、中文输入法真实候选框与 Tab、切换会话、原生权限弹窗和撤权体验。
2. 经明确同意后再接入指定测试账户和预算。核对旧标题设置、真实回复建议、草稿目标提示、延迟和质量。Jev 可完全不配；单独选测真实分类服务，不让它参与实时 Tab 或授权。
3. 核对真实账户切换、供应商共享开关、音色和声音质量、MCP 与后台各自的权限，以及 Catalyst 实际媒体任务。不复用模拟授权，不默认允许计费。
4. 确认正式版本下限、作者包与客户端交付顺序，再单独决定提交、PR、发布与保留方案。本次未进行发布、日用安装替换或清理。
