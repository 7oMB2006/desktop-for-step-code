# 插件宿主模型代理服务

状态：Desktop v1.0.0 搭载代理服务与原生启动绑定，依赖 [宿主协议 v1](PLUGIN_HOST_CONTRACT.md)及 v018 运行时能力标记。
生产 `main.ts` 已按 runtime 能力标记创建服务，核验原生发现记录后才签发上下文。
preload、renderer 没有新增私有 RPC 或签发接口。插件中心已有通用模式设置、
独立 schema 表单及安全授权状态快照；公开桥只接受 opaque ref 和旧 revision。
安装 SDK 示例不会自动授权；仍需核验消费者、保存设置并逐项确认授权。

## 组件与责任

| 组件 | 当前实现 | 未覆盖或仍待验收 |
| --- | --- | --- |
| `PluginHostBindingStore` / 设置表单 | 安装 receipt、包指纹、模式及配置修订、实例数据目录；通用模式入口，同队列提交 | 完整实包模式切换和恢复验收 |
| `PluginHostBroker` / `PluginHostLauncher` | 主进程签发、原生记录绑定、管理队列、逐能力确认、主动撤销、取消、资源预算及安全状态快照 | 完整 Electron/实包付费确认验收 |
| `StepPluginHostProvider` | 插件显式选定的官方账户和能力模型、窄请求及结果规范化 | 真实账户权益验收、其他提供商 |
| SDK 示例 | 自包含 stdio 服务通过真实 broker 调用及拒绝测试 | 正式市场发布及用户安装验收 |

`step-model-account.ts` 保留四条账户路由。[BVR 专属桥已退役](BVR_HOST_BRIDGE.md)。
Catalyst 的 MCP 绑定在国内 Step Plan 优先提供 `stepaudio-3-asr`，仍需共享、选择和授权；
旧 BVR 的配置及授权不继承，通用前端能力目录不变。
「跟随账户」绑定的是所选账户和插件能力配置的模型，不跟着当前会话的聊天模型切换。
社区包、作者仓库和外部运行时的版本及验收边界见
[市场兼容性](RESIDENT_STEP_EXECUTOR.md#marketplace-compatibility)。

## 主进程签发

服务在 `127.0.0.1` 随机端口监听。`issue(descriptor, worker)` 只能由持有服务实例的
主进程调用，HTTP 不提供申请租约或按 pluginId 查询租约的接口。

签发核对有效 receipt、安装路径、包与声明指纹、已提交模式和配置修订，
以及连接中的 runtime、RPC 对象和会话。每次跟随启动生成独立随机 bearer，
有效期不超过 30 分钟或当前账户到期时间，取较早者。
独立模式不读取宿主账户、不要求宿主登录，返回上下文不含 broker。
返回的上下文与内部租约分离，调用方不能通过修改对象改变服务内的授权。

构造器强制要求主进程提供 `validateConsumer(descriptor, binding, worker)`。
生产由 `PluginHostLauncher` 实现：经 `CapabilityService` 同一管理队列，
将有效安装 receipt、唯一目录、管理目录中的 stdio 消费者与实际原生记录独立比对，
重读声明和执行指纹，拒绝全局覆盖、冲突来源、失效 transport 或含糊身份。
不能凭插件自报 ID、PID、已启用状态或 Full Access 取得身份。

## 原生启动与门控

仅当 staged manifest 含 `desktop-plugin-host-launch` 时，主进程启用宿主启动协议。
常驻覆盖层还要求会话自身的 Desktop 启动绑定、通过准入的 stdio 声明和 Windows Job，
不会把功能标记当作会话授权。原生延后 `dfsc.host.json` 声明的消费者，
在真实 sessionManager 下保存一次性私有记录；其他 MCP 保持既有启动行为。
主进程通过私有 `desktop_plugin_host` RPC 查询、复核并启动该消费者。
没有有效模式、账户或配置时拒绝本次托管启动，不签发租约；已启用异步启动的
runtime 收到终结结果后按既有缺失工具提示继续聊天，不默认沿用账户。

接线等到会话和实际模型恢复完成；供应商/登录事务期间仅记录等待中的新 transport，
事务门控释放后再核验。撤销会清理等待记录，不给旧连接自动重新签发租约。
上下文只注入这一次消费者启动的 `DFSC_LAUNCH_CONTEXT`，不写入全局环境。
继承的 `DFSC_HOST_*`、`DFSC_LAUNCH_*` 和原生启用标记在 runtime 环境边界被清除。
私有正常响应不进入事件，超时后迟到或无法匹配的响应同样丢弃；
hosted 初始化/目录错误规范化，不把原始错误中的上下文转发给界面。
关闭会话会等待进行中的延后启动完成清理。

## 确认与失效

上下文查询核验原生消费者和已保存的账户/模型，不读取聊天模型，不调用模型、不申请付费确认。
首次调用某能力时，经既有 `pool.confirm` 等待明确同意，展示插件、模型、
地区、Plan/API 渠道、数据发送及费用提示。后台会话不能弹确认时直接拒绝。
用户也可以在插件配置的模型行点击「立即授权」，在同一宿主确认流程中
提前批准当前前台会话的现有租约。提前授权本身不发模型请求，不签发或续租。
没有提前授权时，首次调用仍会请求确认。设置页只持有临时授权对象引用，
不持有 Broker 凭据；确认依旧按租约和能力记录。未确认不会自动放行。

确认按租约与能力分别记录；同能力并发请求共享一次确认。
拒绝后该租约不反复弹窗，也不自动换账户、模型或计费渠道。
单个调用取消不会取消另一个仍在等待的确认用户；最后一个等待者取消后结束确认。
确认后和返回结果前再次核对身份、账户、已应用模型及修订。

插件权限页的持久决定与上述租约确认分开。通过宿主预检的同一安装实例升级时，
仅对原 HTTPS 社区市场、同一来源、版本递增且资源符合本地 `origin/main`
锁文件的包，沿用连续声明的同入口、同调用方、同能力的持久决定（包括禁止与每次询问）。
市场替换的 README 按该提交的分发副本校验。工作区、账户、地区、计费渠道和模型仍逐项匹配。
新权限、移除后重新加入的权限、本地替换和无法核实的来源均不继承。
这不会恢复已撤销的授权、转移临时许可、续签租约或自动选择账户。

`invalidate(worker?)` 撤销指定 runtime 或全部租约，并中止已开始和排队的请求。
过期和 `close()` 同样中止。即使 provider 忽略取消，调用方和并发槽位也会按截止时间退出。
取消不保证已送达提供商的请求不产生费用。

主进程已将官方账户切换/退出/刷新、会话重载/关闭、runtime 重启、
插件配置/管理操作和全局 MCP 保存接入主动失效钩子。
同一原生会话切换聊天模型不撤销 Broker 租约；原生进程或 RPC 被真正替换时仍须重新签发。
请求检查会拒绝旧身份，但不能替代这些钩子对进行中请求的立即撤销。
现有配置/更新操作与启动描述核验共用 `CapabilityService` 管理队列；
通用模式设置写入也进入同一队列，binding store 不是跨 writer 锁。
状态观察不会因临时设置门控而永久撤销健康租约；实际调用仍失败即撤销。
独立配置及模式指针为两个提交，第二步失败必须明确报告并保留草稿，
不能将部分成功伪装成旧选择仍有效。
单个启动失败只释放自己的租约，不撤销健康的其他消费者。
租约过期或撤销后需要显式重启，不透明续租。Cron 恢复准备仍保持延后，
本轮不自动接线或补跑 Cron 插件。

## 路由和能力

在插件设置显式选用 Step Plan 或开放平台 API。两者使用当前已登录且匹配的官方账户；
DFSC 只有一个官方账户槽位。来源绑定保存于主进程；同槽位换账号、渠道或地区不会
自动接管旧选择。允许声明了独立配置的插件使用自己的配置，不回退到它。
配置页把连接开关和逐能力选择分开。旧式启动模式选整套来源；支持 `routed` 的消费者
可把不同能力分配给当前官方账户或自己声明支持的独立配置。未分配的能力不启用，
不重叠，也不自动回退。保存关闭后撤销该插件的宿主租约，
保留已保存的模型和独立配置，不再为它签发启动上下文。已运行的独立连接不走 Broker，
需要重启会话才会停下。恢复必须显式保存并重启会话，旧租约的批准不随配置恢复。
自定义供应商和官方双账户并存尚未接入。
账户秘密和绑定代号不进入插件、renderer、运行时认证投影或诊断；设置页只拿到当前
可选渠道/地区和用于防止过时保存的不透明票据。普通聊天模型不是其中一项。

| 账户配置 | 固定提供商根路径 |
| --- | --- |
| `step_plan` | `https://api.stepfun.com/step_plan/v1` |
| `step_plan_oversea` | `https://api.stepfun.ai/step_plan/v1` |
| `platform_cn` | `https://api.stepfun.com/v1` |
| `platform_oversea` | `https://api.stepfun.ai/v1` |

| 能力 | 当前适配 |
| --- | --- |
| `model.text` | 插件设置选定的适配模型，`/chat/completions` |
| `model.video` | 插件设置单独选择，受渠道/地区的视觉模型目录限制 |
| `model.image` | 插件设置单独选择，受同一视觉模型目录限制；单张 JPEG/PNG/WebP，内联 base64，解码后最多 10 MiB；单独授权 |
| `model.asr` | `stepaudio-2.5-asr`，国内另支持 `stepaudio-3-asr-max`，同渠道 `/audio/asr/sse`；本适配器仅接受 WAV |
| `model.tts` | 专用模型，沿用同账户、同地区、同 Plan/API 渠道的 `/audio/speech`；MP3/WAV/PCM 内联结果 |

按 2026-12-28 国内个人 Step Plan 公告，国内 Plan 新预设优先 `stepaudio-3-asr-max` 和
`stepaudio-3-tts`，使用套餐 Credit。保留原有 2.5 选择，不覆盖已绑定模型或扩大单模型共享。
其他渠道默认 2.5；国内外开放平台也可选择 `stepaudio-3-tts`。失败不切换模型或计费渠道。
异步 `stepaudio-3-asr` 不走 SSE，不作为识别候选。
国内开放平台额外适配 `step-tts-2`、`step-tts-mini`，海外不开放这两个未列入当地文档的模型。
设置页使用通用模型菜单保存到原 `models['model.tts']` 修订，不继承聊天模型或新增付费授权。
模型菜单和宿主调用共用 `Desktop/src/step-host-catalog.ts`。新渠道或模型须按官方
文档及具体路由更新目录与回归；允许调用不代表已验证该用户的权益或额度。
正式 `step-5` 适配中国大陆和海外各自的 Step Plan、开放平台按量 API，通过 `/chat/completions` 提供文本、图片与
视频理解（本适配器仅接受 MP4 视频），输出均为文本；不适配图片生成、TTS 或 ASR。
依据[官方 Step Plan 推理接入](https://platform.stepfun.com/docs/zh/step-plan/integrations/reasoning-api.md)
及 [Step 5 模型规格](https://platform.stepfun.com/docs/zh/guides/models/step-5.md)。
海外依据 [Step Plan 推理接入](https://platform.stepfun.ai/docs/en/step-plan/integrations/reasoning-api.md)
及[开放平台概览](https://platform.stepfun.ai/docs/en/quickstart/overview.md)，`step-3.7-flash` 也适配海外按量 API。
按[中文公告](https://platform.stepfun.com/docs/zh/announcements/step-5-preview-retirement.md)
和[英文公告](https://platform.stepfun.ai/docs/en/announcements/step-5-preview-retirement.md)，
2026 年 12 月 18 日北京时间 12:00 起仅 Step Plan 下线 `step-5-preview`。按量 API 仍可使用。
旧 Plan 插件绑定不可调用，须重新选择并保存；不转移授权，不跨渠道回退。
聊天的 Plan 默认值映射到正式版，历史会话需明确重选，收藏保留原 ID 并按当前目录显示。
不改写按量 API、自定义供应商或历史用量记录。未选择模型的能力
不调用，也不取聊天模型补齐。旧 `follow` 快照只保留为待确认草稿；新选择不向旧版降级为跟随。

正式版在设置、Broker 上下文及提交前均要求同一已绑定账户、同一渠道的认证
`GET /models` 返回精确 `step-5`。目录没有该 ID、拒绝访问、没有目录或服务失败时，
设置显示对应原因，无推理、重试或回退。旧 SDK 协议保留规范错误码。目录可见仅表示
该账户列出了这个 ID，不保证推理权限、套餐充足或成功；原有确认及上游计费规则不变。
前端的 `account.models` 保留原始账户 ID 列表，`capabilities` 仅在适配且目录列出时
才展示正式 `step-5`；不因此将任意目录模型变成可调用模型。

单次最多 1000 个 Unicode 字符、音色 ID 最多 128 字符，拒绝空白及音色控制字符；
不自动拆分长文本、转换格式、上传音频、复刻/管理音色或请求下载 URL。
提供商返回音频流按 16 MiB 上限读取，核对响应 MIME 后转为规范 base64；
错误、重定向、空结果、JSON/HTML MIME 或格式不匹配不会作为音频转交。
客户端拿到结果后可自行写入自己的 `dataDirectory`，宿主不接受输出路径。

路由及模型白名单依据 2026-11-15 查阅的官方语音合成接口：
[国内](https://platform.stepfun.com/docs/zh/api-reference/audio/create-audio)、
[海外](https://platform.stepfun.ai/docs/en/api-reference/audio/create-audio)。
两份文档均明确给出各自 `/step_plan/v1/audio/speech`，但不据此承诺实际账户的
模型权益、套餐包含范围或免费调用。除正式 `step-5` 的只读目录校验外，上下文只检查受支持的适配组合，
不通过隐式付费请求探测权限；实际拒绝返回规范错误，不自动重试或改走 API。
插件接入说明见 [TTS 接入与交付边界](PLUGIN_TTS_ADAPTER.md)。

候选 wire contract 允许的音频 MIME 比当前 Step 适配器更多，不能据此承诺都能调用。
`available` 表示存在受限适配路径，不是实时余额、套餐权益或成功调用保证。
非 Step 账户、过期账户和未知专用模型不自动回退。
没有重试、任意 URL、任意 header、输出路径、计费渠道切换或偷偷调用独立 Key。

### StepAudio 3

国内 Step Plan 和国内按量 API 使用各自固定端点。下列能力分别声明、选模和授权，
不继承 TTS/ASR 权限。MCP 使用 `dfsc.host.json` 与新版 host-client；前端在
`permissions` 声明对应 ID，调用参数为 `{model, parameters}`，其中 `parameters` 与 MCP `input` 相同。
宿主更新后，旧插件仍需自行声明和实现入口；没有开放音色复刻、任意请求或麦克风权限。

| 权限 | 模型 | 输入和输出 |
| --- | --- | --- |
| `model.audio` | `stepaudio-3-gen` | `{instruction}`，最多 500 字符；返回内联 MP3 |
| `model.audiochat` | `stepaudio-3-chat` | `{audio:{mimeType,data},prompt?}`，WAV/MP3 Base64；返回文字 |
| `model.music` | `stepaudio-3-music` | `{caption,lyrics?,instrumental?}`，纯器乐不传歌词；最终返回 MP3 |
| `model.transcription` | `stepaudio-3-asr` | `{url,format,channels?}`，提供方读取公网 HTTPS 音频，格式 wav/mp3/ogg/m4a；最终返回文字 |
| `model.realtime` | `stepaudio-3-realtime` | `{action:"open",voice,instructions?}` 返回 `session`，后续使用该句柄 |

音乐和转写提交返回 `{type:"pending",job}`。间隔至少 5 秒用同能力和 `{job}` 查询，
不要重新提交。任务句柄保存在主进程内存，绑定调用方、渠道、模型和账户；MCP 还绑定启动租约。
最长 24 小时，退出、租约撤销或账户失效后不可复用。网络中断后提交结果不明时不要自动重发。

实时对话使用 `{session,action:"send",pcm}` 传 PCM16 Base64（每块最多 96000 字节），
`commit` 提交一轮，或 `text` 附 `text` 发文本；`read` 取出增量 `{pcm,text,done}`，
`interrupt` 打断，`close` 释放。每次操作仍走权限和用量检查，频繁收发前可由用户选择会话授权。
同一调用方限一个连接，空闲 90 秒关闭。插件不能通过该接口打开宿主麦克风。

## 请求预算

- 严格 JSON POST、精确 Host、单个 bearer；拒绝任何 Origin，包括空值。
- 仅 `/v1/context`、`/v1/invoke`、`/v1/cancel`，不接受查询参数或浏览器跨域入口。
- 每实例每会话并发 2、全局并发 8、队列 32；最多 64 个有效租约。
- 单租约至多 1024 个不重复 requestId；取消只作用于本租约。
- 排队 30 秒、确认 60 秒、provider 180 秒；租约到期独立生效。
- 请求 JSON 32 MiB；Step 文本/ASR 原始响应上限 2 MiB，TTS 音频上限 16 MiB；通用结果另按候选协议校验。
- 提供商错误与非预期异常规范化，不向插件转发原始响应体、账户资料或请求头。
- 图片提供商失败会在本机日志中记录失败阶段、渠道、地区、模型及请求 ID；
  HTTP 状态码和符合格式的上游请求 ID 在可用时记录。不记录密钥、图片、提示词或响应正文。
- 以上是资源预算，不是插件金额/Token 消费硬上限，也不是账单对账或剩余额度查询。

## 验证边界

`Desktop/tests/plugin-host-broker.test.ts` 使用真实服务、安装 receipt 和模式存储，
提供商 fetch、账户及确认均为隔离 fixture。
`sdk-host-starter/test/broker.test.mjs` 使用真正官方 MCP client 启动自包含 SDK 子进程，
从无依赖的安装副本通过 HTTP 调用实际 broker 和 Step adapter，再由假 fetch 返回结果。
这些用例验证 Step adapter 的路由，但不代表真实账户权益可用。

`Desktop/tests/plugin-host-runtime.test.ts` 使用固定 pin 的实际 runtime、原生发现、
私有 RPC、安装 receipt、真实管理目录和 SDK 子进程，并通过测试专用 MCP proxy
触发同一子进程工具。它覆盖门控释放、确认、broker 调用、账户撤销、全局覆盖、
初始化错误回显隔离及关闭 opt-in 的兼容行为；provider 为隔离 fixture。
没有借此声称实际 Step 请求、真实权益或生产界面已验收。

TTS 另有生产适配器及真实 broker/client/SDK 子进程的离线回归，提供商音频为合成 fixture；
不证明真实音色、音质、账户权限或实际扣费。

2026-11-18 在独立 Windows Electron 源码验收环境中，以中国区 Step Plan 账户验证：
StepAudio 非流式 TTS 返回有效 WAV；图片插件通过 `model.image` 调用
`step-5-preview` 返回与测试图片一致的描述，并核对了渠道、模型及图片哈希。
图片首次请求返回 `PROVIDER_FAILED`，单次复测通过；首次失败原因未确认。
这些结果不覆盖正式安装包、其他地区或模型、开放平台 API，也不验证账单或套餐额度。
上述 2026-11-18 验收不包含 BVR 迁移、社区市场发布物或常驻执行覆盖层。
