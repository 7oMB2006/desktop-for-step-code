# 插件宿主模型协议 v1

状态：Desktop v1.0.0 已搭载，受运行时能力标记、插件身份和显式授权约束。
已交付声明校验、模式提交参考实现、host client、官方 MCP SDK 打包及离线验收。
后续实现了通用 broker、确认回调、Step provider adapter 和原生启动绑定，
见 [代理服务及其边界](PLUGIN_HOST_BROKER.md)。
生产启动器仅在 runtime 能力标记和已提交模式均有效时签发一次性上下文，
已接主动失效、既有确认抽屉及用户模式选择/授权状态界面；
隔离界面和 IPC 验收不替代真实账户或实包付费确认。
没有模式时原生消费者保持延后，安装示例不会自动获得宿主模型调用能力。
凭据隔离和 Broker 分开实现，v1.0.0 的 v018 运行时同时带有两项能力。
产品范围及第三方代码风险见 [插件信任与运行边界](PLUGIN_TRUST_BOUNDARY.md)；
本协议是受限宿主能力授权，不是任意代码插件框架或恶意本机代码沙箱。

## Model Services 候选扩展

最低联调宿主为包含此扩展的 DFSC 1.0.5 Model Services 预览构建，不能仅按版本号判断；正式最低版本尚未发布。
用户需升级客户端；使用新声明的作者还需交付新插件包。现有 v1 不带 `routing` 的安装保留旧语义。
以下字段位于 `dfsc.host.json`，示例适用于已声明 `model.text` 和 `model.image` 且两者均支持独立服务的插件：

```json
{
  "routing": {
    "version": 1,
    "groups": [
      { "id": "core", "required": ["model.text"], "optional": ["model.image"],
        "sources": ["host", "independent"], "sameAccount": true }
    ]
  }
}
```

每项能力恰好归入一组；同组来源一致，必需项不可省略。宿主按一份绑定选择一个账户，
不对插件直连的外部账户作身份保证。预设只修改草稿，提交不授权，保存后需重启会话。
旧选择无法映射时暂停并保留原选择供核对。独立工具可保留自己的设置，宿主不代付。

仅当组允许单独使用文本时，可选择共享文本服务。`models["model.text"]` 使用宿主返回的选择标识，
不可同时混用 Step 账户票据或其他宿主模型。新客户端上下文中
该能力的 `channel` 为 `service`、`region` 为 `provider`，`model` 为实际模型名；
请随包更新 `examples/plugins/host-client`，不要将此来源解释为 Step 计费。实际目标变化
会使旧租约失效。未共享、未授权、预算不足或服务不可用时不切换来源。

模型池扩展（开发中，最低发布版本待确认）：读取 `bindings.read()` 中 `model.text` 行的
`textChoices`，不要自行拼接标识。`selection: "default"` 跟随 `pool: "auxiliary" | "decision"`
的默认文本模型（`dfsc-auxiliary`、`dfsc-decision`），与宿主用途开关和覆盖项无关。
`member` 固定池内成员，移出即失效；`fixed` 固定共享资源，与池成员关系无关。
旧版没有这些元数据时不推测池归属。决策池仅提供已共享的普通文本资源，不提供 Jev 或
结构化决策接口。池不代替供应商共享或逐插件授权；同一调用身份下同一实际目标共用权限和预算。
绑定变更后重新读取并核对，保存不启动调用，MCP 重新启动后取得新租约。
详见[前端 SDK 与权限](PLUGIN_FRONTEND_CAPABILITIES.md)和[设计决策](MODEL_SERVICES_ADR.md)。

## 作者从哪里开始

1. 只做提示、技能或离线工具：沿用原生资源或 `config-starter`，不用申请宿主模型。
2. 需要独立服务：使用 `dfsc.settings.json`、既有 `json-file-v1` 读取器及独立 Key。
3. 需要使用 DFSC 已登录账户额度：参考 [SDK 打包示例](../examples/plugins/sdk-host-starter/README.md)和本协议。
   安装、声明、启用服务和 Full Access 都不是付费授权。

已启用 MCP 的连接准备发生在会话运行时启动阶段，不以当前自然语言问题需要该工具为前提。
宿主消费者的发现、身份核验、签发上下文和 MCP 握手，不等于模型已经调用工具或业务成功。
本协议的首次调用确认只覆盖声明并经 broker 接入的宿主能力，不承诺拦截插件自身的
全部启动、文件、网络或独立服务计费行为。

作者可以继续在 BVR、StepAudio 等原项目内维护适配子目录，
不要求另建“DFSC 专用仓库”。作者仓库负责源代码、固定依赖、构建及许可；
市场快照负责可安装资源与内容锁。用户安装不执行 npm/pip 或作者构建脚本。

## 四份声明

| 文件 | 作用 |
| --- | --- |
| `step.plugin.json` | 原生资源、MCP 启动和版本；身份仍以它为准 |
| `dfsc.plugin.json` | 作者、说明、分类与显式外链，不是前端执行入口 |
| `dfsc.settings.json` | 可选独立配置；不存宿主授权开关或账户凭据 |
| `dfsc.host.json` | 可选宿主能力申请；不含授权结果、账户、模型、地址或 token |

```json
{
  "schemaVersion": 1,
  "hostApiVersion": 1,
  "consumer": { "kind": "mcp-stdio", "server": "example" },
  "capabilities": ["model.text"]
}
```

声明最大 64 KiB、每包一个消费者、1–5 个不重复能力。
当前能力为 `model.text`、`model.image`、`model.video`、`model.asr`、`model.tts`。
图片理解是宿主 v1 的扩展能力：旧宿主不接受包含 `model.image` 的声明。
插件升级前请核对目标宿主并使用新版协议客户端，不把图片声明当作已授权。
未知能力或主版本不能获得部分授权。
JSON Schema 在 `plugin-schemas/dfsc.host.schema.json`，
有效/无效公共样例在 `examples/plugins/host-client/declaration-cases.json`。
Schema 只做结构检查，运行时还要核对实际原生服务、安装来源与 transport。

可选字段 `independentCapabilities` 声明哪些能力可以按行分配给插件独立配置。
它必须是 `capabilities` 的非空子集，不得重复，并与同一消费者的有效
`dfsc.settings.json` 一起使用。只有实现了逐项派发的插件才应声明；旧宿主不识别此字段。
可选字段 `independentTools: true` 表示独立配置还能供插件自己的工具使用，
不必占用任何模型行。它也要求同一消费者的有效 `dfsc.settings.json`，但不会为任何行新增
独立来源选项：该选项仍由 `independentCapabilities` 声明。旧宿主不识别新字段；
插件作者应使用能解析空路由集合的客户端并声明兼容宿主。不声明这两个字段的插件保持原有模式。

### 原生启动字段

固定 pin 的原生 MCP 支持 `command`、`args`、`cwd`、`env`、`url`、
`bearer_token_env_var`、`http_headers`、`env_http_headers`、`enabled`、
`startup_timeout_sec`、`tool_timeout_sec`、`enabled_tools`、`disabled_tools`、
`oauth`。其中 OAuth 子字段为 `client_id`、`client_secret`、`scopes`、
`callback_port`。字段存在不代表通用 host API 支持相应 transport。

本候选只绑定原生清单内联 `mcpServers` 中的一个 stdio 服务：
必须有非空 `command`，不能同时带 URL、HTTP 认证/头字段或非 stdio transport。
`args` 至多 64 个，每项至多 8192 字符；`cwd` 若提供，只能是包内相对目录。
未提供 `cwd` 时原生 runtime 将工作目录锚定到安装包，因此示例入口使用
`["dist/server.mjs"]`。没有 `${PLUGIN_DIR}` 等自创变量替换约定。
本候选不把个人 HOME、调用项目目录或 DFSC 内置 Node 路径作为作者依赖契约。
命令使用 `node` 时，本机 PATH 必须已有受测 Node；宿主不自动安装。

`DFSC_HOST_*`、`DFSC_LAUNCH_*` 环境名由宿主保留，大小写不敏感地拒绝作者覆盖。
运行时以真正的启动记录绑定消费者，拒绝全局 transport 覆盖、冲突来源、
含糊身份和未完成安装；单靠候选声明校验器不能替代这项原生核验。
手工原始 MCP 和远程 MCP 首版不获得通用 broker 身份。

`DFSC_INDEPENDENT_PLUGIN` 是旧版环境兜底的兼容标记，不是 Key 或授权凭证。
新隔离 runtime 不靠它保护账户；既有 `json-file-v1` 配置绑定仍要求其原有声明，
本轮不顺带改变旧配置消费者的识别条件。

## 来源选择与提交

`PluginHostBindingStore` 是主进程实现，不能作为插件工具调用或 renderer 接口。
它要求宿主已有有效安装 receipt、唯一实例、精确安装路径和匹配的包指纹。
宿主每个 profile 只能持有一个实例，且将配置、更新、模式操作放进同一个管理队列；
当前类不是跨进程锁或任意两个 writer 的事务服务。

持久化形式：

```text
step-runtime/desktop-plugins/
  host/selections/<instance>/<revision>.json
  host/bindings/<instance>.json
  data/<instance>/
```

先写不可变 snapshot，再重核旧 revision，最后原子替换唯一 binding 指针。
指针包含 snapshot 字节哈希；中断产生的未引用 snapshot 不会自行成为有效模式。
同一 writer 并发保存使用旧 revision 时只有一次成功，不能覆盖较新的选择。
包/清单变更、卸载或损坏的指针不会恢复旧权限，不猜测最新文件来恢复选择。
同源更新已提交有效新 receipt 时，若原选择仍具有合法结构、哈希、
同一实例和插件 ID，但包指纹属于旧包，则投影为 `unconfigured`，
允许用户打开设置并明确重选。旧指针和快照保持原样，直到新选择提交；
不把旧专用模型选择套入新能力清单，也不因新增能力而自动授权。
坏指针、坏快照和身份不匹配仍拒绝，旧包描述和旧启动上下文继续失效。

- Broker 模式不读取独立配置、不要求独立 Key，`configurationRevision` 为 `null`。
  `dfsc-launch-v1` 保留 `mode: "follow"` 表示走 Broker，不是跟随聊天会话模型。
- `independent` 必须引用已提交且符合必填规则的独立配置修订，启动不含 broker。
- 独立配置改变后旧选择仍可显示，但 `configurationCurrent` 为假，拒绝启动；
  可以显式重新绑定有效配置或切回跟随，不会被坏旧配置困住。
- 主进程的 v2 快照绑定用户选定的官方账户，并存储每项声明能力的模型；改变选择
  生成新 revision。旧 v1 `follow` 快照不能签发新租约，需重新选择。
- v4 `routed` 快照保存独立能力集合、独立配置修订，以及可选的一套官方账户和模型。
  两组能力不得重叠，没有分配的能力不可用，不会自动回退到任何来源。
  声明 `independentTools` 的消费者可保存空的独立能力集合；官方账户可已选定但没有模型，
  不签发租约。两边都没有模型时，仅在有效独立配置已启用的情况下启动插件工具。
  当前仍只有一个官方账户槽位，不能同时借用 Step Plan 和开放平台 API。
  桌面端分别加密保存两个渠道的绑定标识。切走后原绑定不可调用，切回同一份保存的
  凭据可重新匹配配置，但旧选择票据、快照和租约均失效。重新登录、移除后重加或
  更换地区需要重新绑定；仅同地区同 UID 的已验证凭据刷新可延续绑定。
  旧宿主不接受 v4 指针；不自动迁移旧选择或复用授权。
- 启动对象的 v1 `models` 仍只投影 ASR/TTS，所有能力的实际可用模型读取
  `/v1/context`；不可用仍使用 `CAPABILITY_UNAVAILABLE`，旧客户端不需认识新的枚举或字段。
- 失败发生在指针提交前，旧指针保持不变；提交后的账户/配置变化属于撤销/待重启，
  不能伪装成原模式仍有效。现有配置、更新及启动核验已共用管理队列并撤销租约；
  通用模式设置入口也通过同一队列提交，不允许并行绕过的模式 writer。
  独立配置与模式指针不是同一原子事务：前者提交后若后者失败，
  返回 `capability:host-selection-incomplete`，旧启动已失效；
  界面保留草稿，必须重新核对并保存，不能声称旧模式仍然可用。
- 数据目录由宿主在包外创建并校验，同源更新保留实例和数据。
  重装新建实例，不自动接走旧数据。卸载清理数据必须另行确认。

参考实现通过 corruption、orphan snapshot、并发修订、无 Key 跟随、
独立配置变化恢复、更新后明确重选和 junction 越界测试；
不等于任意 schema 迁移、跨版本自动继承授权或全部平台已完成原生验收。

## 受信启动上下文

格式为 `dfsc-launch-v1`，经宿主保留环境 `DFSC_LAUNCH_CONTEXT` 单次注入，
JSON 最大 16 KiB。不是包内配置、全局 `host.json` 或插件自报请求。

| 字段 | 含义 |
| --- | --- |
| `version`、`mode` | 协议与是否存在 Broker 租约（`follow` 有、`independent` 无） |
| `pluginId`、`consumer` | 从包声明及真实启动记录确定的身份 |
| `instance`、`fingerprint`、`declarationHash` | 安装实例、包和能力声明绑定 |
| `revision`、`configurationRevision` | 宿主选择及独立配置引用，不含秘密 |
| `launchId`、`runtimeId`、`sessionId` | 本次进程启动、runtime 和调用会话 |
| `accountRevision`、`capabilities`、`models` | 账户选择修订、申请集合与专用模型选择 |
| `dataDirectory` | 宿主分配的实例包外目录，不是任意文件授权 |
| `broker` | 仅跟随模式包含 `origin`、`token`、`expiresAt` |
| `independentCapabilities` | 仅逐项路由启动存在，列出明确分配给插件直连的能力；空数组表示有独立配置但没有直连模型 |

broker origin 必须是精确的 `http://127.0.0.1:<port>`，
不含 userinfo、路径、查询或片段。调用 token 为 32 字节随机值的 base64url，
每次启动独立，剩余有效期不超过 30 分钟。SDK 不续租，不接受其他地址。
提供商 Key、OAuth、Cookie、独立配置秘密均不在上下文中。

标准 client 先删除环境载荷，再解析和核对编译时 pluginId/consumer；
解析失败也不把载荷留给普通后代。连接资料只保存在闭包，不出现在 client 的 JSON 中。
它不能认证一个由用户手工伪造的启动环境；可信来源必须由生产 launcher 保证。
token 是 bearer，持有被复制的有效 A token 者仍可能冒用 A。
不以 PID、自报身份或这个 SDK 宣称本机恶意代码沙箱。

有 `independentCapabilities` 时，插件必须先按能力派发：列出的能力只走独立直连；
每次直连前读已提交的配置并核对 `configurationRevision`，读不到或修订不匹配则拒绝。
有 Broker 时，`capabilities` 和 `/v1/context` 只包含分配给 Broker 的能力，直连行不出现在租约里；
没有 Broker 时，`capabilities` 就是独立直连集合。其他能力不调用任何来源。
没有该字段则不启动逐项独立派发。声明 `independentTools` 的插件自行定义其业务工具；
收到空数组时仍需核对配置修订，但任何未分配的模型行都不能借此直连。
Broker 调用失败不改走独立配置，反之亦然。
保存后须重启会话应用；Broker 可撤销租约，但不承诺在进程重启前拦截插件自身的直连行为。

## 窄请求协议

所有请求是携带租约 Authorization 的 JSON POST；无浏览器接口和任意 fetch。
实际 broker 必须拒绝 Origin、错误 Host、错误方法/路由、过期及撤销租约。
client 禁止 HTTP 重定向，并核对响应结构，不将原始错误体转交作者工具或界面。

| 路径 | 请求 | 成功响应 |
| --- | --- | --- |
| `/v1/context` | `{}` | `version: 1`、context `revision`、逐项能力可用性/原因与已应用模型、地区、Plan/API |
| `/v1/invoke` | `requestId`、context `revision`、`capability`、`input` | `version: 1`、同一 `requestId`、规范化 `result` |
| `/v1/cancel` | `requestId` | `version: 1`、同一 `requestId`、`cancelled` |

上下文查询不调用模型，也不授权。invoke 的 revision 是这次 context 的修订，
不是磁盘模式 snapshot 的 revision；账户、会话、模型或权限变化后必须拒绝旧值。
首个付费请求应等待宿主确认，后台无法确认时返回 `AUTHORIZATION_REQUIRED`。
只有同一租约能取消自己的请求。client 不重试、不自动刷新 revision 重发、
不读取环境中的独立 Key、不从 Plan 切 API。

输入为有界消息、内联 video/audio，或 TTS 的文本、voice、格式；
不接受任意 URL、输出路径或自选请求头。文本结果至多 2 MiB；
请求 JSON 32 MiB；响应 JSON 24 MiB；TTS 解码音频 16 MiB，
且 MIME 必须与所请求的 mp3/wav/pcm 一致。
能力申请不证明账户实际支持该能力或模型，未知组合必须明确不可用。

国内 Step Plan 新预设默认 `stepaudio-3-tts`，其他渠道默认 `stepaudio-2.5-tts`。已有选择不变；
`step-tts-2` / `step-tts-mini` 仅适配国内。沿用当前官方账户的地区和 Plan/API，
不沿用聊天模型。Step 接口单次文本最多 1000 个 Unicode 字符，比通用 wire 上限更窄；
超出时明确拒绝，不偷偷拆成多个计费请求。音频内联返回，不包括文件上传、
音色管理/复刻或任意提供商参数。具体接入与真实权益边界见
[TTS 接入说明](PLUGIN_TTS_ADAPTER.md)。

候选 broker 资源预算为每插件每会话并发 2、全局并发 8；
排队 30 秒、确认 60 秒、provider 180 秒，client 总等待不超过 270 秒。
broker 已实现这些预算及取消/撤销，生产启动链按能力标记启用；
过期/撤销后必须显式重启，不自动续租。
取消、断连或撤销不保证提供商已经接受的请求不计费。

失败形状为 `{"version":1,"error":{"code":"DENIED"}}`，不附原始 provider body。
错误码与 TypeScript 类型、边界检查共用 `host-client/protocol.mjs`：
`HOST_UNAVAILABLE`、`UNSUPPORTED_VERSION`、`INVALID_REQUEST`、
`CAPABILITY_UNAVAILABLE`、`AUTHORIZATION_REQUIRED`、`DENIED`、
`STALE_CONTEXT`、`CANCELLED`、`TIMEOUT`、`TOO_LARGE`、
`PROVIDER_FAILED`、`BUSY`、`CLOSED`。

## 模式与授权状态界面

插件中心提供通用的「使用我的 Step Plan 额度」「开放平台 API（按量计费）」和
「独立配置」。安装后默认不选，只能选已连接的官方渠道；没有兼容独立 schema
的消费者不开放独立配置，旧宿主能力标记缺失时不能保存或隐式启用。
独立模式复用 `dfsc.settings.json` 的受限字段与秘密写入协议；
保存 Broker 账户绑定不读取独立 Key，不要求填入虚假 Key。

公开桥只有 `pluginHostSettings({ ref })` 和 `pluginSaveHostSettings(...)`，
以 opaque ref、旧 revision 和受限字段校验，主进程选择实际会话；
渲染进程不能指定 worker、路径、receipt 或签发租约。
返回逐项能力、实际模型、Plan/API、地区及本次启动授权状态的查询快照，
不返回账户秘密、bearer、私有启动上下文或磁盘 snapshot。
首次调用确认仍由 broker 发起，保存、启用和 Full Access 都不是付费授权。

读取不启动 worker，保存不重启会话；保存后显示待重启。
保存失败、服务开关、会话切换和显式重启使旧观察失效，再查状态不覆盖草稿。
迟到响应不能恢复旧会话的授权；读取失败保留错误，不自动无限重试。
只查询状态不会因为临时设置门控而撤销健康租约，也不会重新签发或续租。

## 下一阶段门槛

通用模式选择/授权状态界面及同队列写入已接入候选源码；
仍须完整 Electron/实包付费确认流程和真实账户权益验收。[BVR 旧桥已退役](BVR_HOST_BRIDGE.md)。
原生启动绑定、全局 transport/来源核验和主动撤销已接入候选源码，
实际 runtime/SDK 回归使用隔离 provider，不能替代真实权益验收；
Cron 恢复不自动接线；TTS 已有受限生产适配，但真实账户和付费权益仍待验收。
市场作者入口、固定 SHA 同步和未知旧宿主提示也须跨仓库验收；
本轮不改市场仓库或 StepAudio/BVR 发布物，不宣称整个计划 [Ⅱ]/[Ⅲ] 已完成。
离线 `mockHost` 只测 wire contract，不是可部署 broker。真实 broker/Step adapter
与官方 SDK 的离线音频测试也不证明真实账户 TTS 权益可用。
