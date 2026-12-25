# Usage [Ⅱ]：本会话消耗估算

## 范围与展示

- 上下文右栏随已经生效的官方账户显示 Plan 的 M Credit 或 API 的金额，不提供改变真实计费方式的展示开关。
- 估算仅覆盖桌面主会话收到的模型响应，不含搜索、并行子代理及上下文维护调用；不是账户余额、完整任务成本或官方账单。
- 第三方供应商只保留 Token 统计，费用显示 `--`。未来手动配置第三方价格属于 Usage [Ⅳ]，P2，暂不排期。
- 海外 Plan 的 Credit 换算尚未核实，显示不可估算；未知模型、路由模型及无有效用量的响应不伪装为免费。
- 历史会话没有请求身份和规则快照，不按当前账户补算。已有账本不随上下文压缩丢失。
- 估算标题旁使用圆圈感叹号入口，悬停或键盘聚焦复用现有 Tooltip 与入场动画，展示估算范围、规则及当前账户的历史分组，不增加常驻展开行。

## 规则依据

规则表版本：`step-estimates-2026-12-23`。需随官方价格公告重新核查，不能将此版本视为永久价格。

官方资料：

- https://platform.stepfun.com/docs/zh/step-plan/pricing.md
- https://platform.stepfun.com/docs/zh/announcements/step-plan-usage-adjustment.md
- https://platform.stepfun.com/docs/zh/announcements/step-plan-upgrade.md
- https://platform.stepfun.com/docs/zh/guides/pricing/details.md
- https://platform.stepfun.com/docs/zh/announcements/step-5-preview-price-adjustment.md
- https://platform.stepfun.ai/docs/en/guides/pricing/details.md
- https://www.gov.cn/zhengce/content/202411/content_6986380.htm
- https://www.hko.gov.hk/en/gts/time/calendar/pdf/files/2027e.pdf

本地输入、缓存读取、输出单价均以百万 Token 为分母：

| 模型 | 国内 API（CNY） | 海外 API（USD） |
| --- | --- | --- |
| step-5、step-5-preview | 7 / 0.70 / 20 | 1 / 0.10 / 2.7 |
| step-3.7-flash | 1.35 / 0.27 / 8.1 | 0.2 / 0.04 / 1.15 |
| step-3.5-flash、step-3.5-flash-2603 | 0.7 / 0.14 / 2.1 | 0.1 / 0.02 / 0.3 |
| deepseek-v4.1-flash（低谷） | 1 / 0.02 / 4 | 不估算 |

Plan 的 M 是百万 Credit，不是百万 Token，也不是套餐购买价格。按公告的 Credit 记账等价及模型用量估算；国内正式 Step 5 沿用 Step 5 Preview 的本地基础估算值 7 / 0.35 / 20。Preview 的 Plan 缓存基础值曾与官网用量截图相符；正式版沿用该值是估算口径，不是官方公布的套餐单价，也不能作为精确扣量承诺。

国内 Step 5 和 Step 5 Preview 按北京时间工作日 09:00–12:00、14:00–18:00 的请求开始时间应用高峰双倍估算。历史保护资格由用户在账户设置中确认：适用于公告定义的历史付费且保留原权益的订阅，不能仅凭套餐名称推断。

国内 API 的历史缓存资格单独确认：北京时间 2026-10-14 00:30 前调用过 Step 5 Preview 按量 API 的账户，缓存读取采用 0.35。与 Plan 历史订阅保护不是同一个资格。

阶跃国内 Plan 和按量 API 的 DeepSeek V4.1 Flash 都以表中低谷价为基础，高峰乘 2；不继承 Step 5 的历史资格。按北京时间周一至周五 09:00–12:00、14:00–18:00 判断，并排除中国法定节假日。日历覆盖 2026–2027 年的法定日期；未覆盖年份遇到可能的高峰时段时返回不可估算。Plan 结果以 M Credit 表示，不是 DeepSeek 10% 子额度的剩余值。

输入采用运行时已经扣除缓存的 `input`；缓存写入按未缓存输入处理；输出已经包含推理 Token，不再加一次 `reasoning`。

## 身份与持久化

- 主进程在运行时启动时绑定已生效凭据，在 `message_start` 冻结账户、地区、模式、规则与开始时间，`message_end` 记入账本。
- 手动资格仅影响后续响应的本地估算，不重算已记账响应，不修改登录、路由或官方扣费。
- 优先使用官方数字 UID 生成不可逆账户标识；无 UID 的 API Key 按凭据隔离。更换 Key 可能被视为另一账户，不擅自合并。
- 账本位于 Desktop `userData/usage-estimates/`，按会话存储；不写入提示词、原始响应或明文凭据。
- 每条记录保存规则与价格版本及计算结果。重复结束事件不重复累计；切换账户和模式只改变当前展示分组，旧分组保留。
- 本功能不改变既有“Plan 失败不得回退直调 API”的路由保护。

## 验证与真实账户验收

本地覆盖价格边界、身份隔离、规则冻结、去重、压缩后保留、重启恢复、未知价格与第三方排除；Electron 验收覆盖账户规则保存及上下文分组展示。真实 RPC 到账本的链路使用本地模拟模型服务验证，不访问真实付费模型。

Windows 本地体验包完成类型检查、构建、13 项估算专项测试及上下文 Electron 验收；此前完整测试为 479 项通过、8 项按条件跳过。安装器元数据、98 个 Desktop 构建文件和 1,157 个运行时文件均通过校验，打包后的账户设置、套餐查询和上下文验收通过。Tooltip 在亮暗主题与窄屏下检查了位置、键盘聚焦和动画，维护者体验后确认展示没有明显问题。以上不代表官方精确扣量审计。

提交 PR 前同步主线 PR #133 后，重新完成冻结锁文件安装、类型检查、构建及账户设置／上下文 Electron 验收；完整序列化测试为 482 项通过、13 项按平台等条件跳过，另有 13 项 CI 策略／执行器测试通过。该结果不代替 macOS 原生运行验收。

维护者于 2026-10-18 确认，安装包真实账户验收已完成。本地估算仍不等于官方余额或逐请求账单；官网聚合延迟、估算范围与缓存比例差异也不能以余额变化直接判定为单条响应的精确计费。
