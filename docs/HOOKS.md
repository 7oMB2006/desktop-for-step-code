# Desktop Hooks v1

Desktop Hooks 把项目中的真实会话事件接到三种用途：观察状态、异步请求宿主动作、在执行前加一道保护。规则、授权与活动记录均由 Desktop 主进程管理。安装插件、信任项目、按项目授权是不同的操作；前两项不会启用处理器。

本文分开说明兼容的声明式用法和新增执行协议。受管 WASM 与可信本地脚本需要带 Desktop Hooks 执行桥的新客户端构建；已公开的 `v1.0.5` 不含此能力，公开最低客户端版本以正式发布为准。不需要额外安装 Node.js 来运行 WASM 或可信脚本。参见[复验步骤](#复验步骤)，区分源码、解包候选及正式发布验收。

## 创建本地完成提醒

1. 在项目会话的输入框提交 `/trust`，在审批面板选择「信任项目并保存」。
2. 打开「设置 → Hooks → 新建规则」，选择该项目，填写规则 ID `finish-reminder`，使用「达到桌面通知条件」和「本地提醒」，保存规则。
3. 对新规则点击「启用此项目的规则」。提交一条普通本地消息，切到别的窗口或会话，等待本轮达到 Desktop 的通知条件。
4. 回到「设置 → Hooks → 执行记录」检查结果。`requested` 表示已请求系统通知，横幅及通知中心仍由系统设置管理。停用规则后，新事件不会再通过此规则请求提醒。

提醒使用固定的中英文文案。前台查看来源会话时按现有通知策略跳过。若通用设置中的任务完成通知也开启，同一轮最多请求一次系统通知。点击通知使用已有会话导航入口。

## 从项目导入规则

把声明放在已登记项目根目录的 `.dfsc/hooks.json`。下面的声明配置一个本地提醒。

```json
{
  "schemaVersion": 1,
  "hooksApiVersion": 1,
  "rules": [
    {
      "id": "finish-reminder",
      "on": "task.completed",
      "match": {},
      "action": { "id": "local.notify", "params": { "preset": "task-finished" } }
    }
  ]
}
```

在「设置 → Hooks → 导入项目 Hooks」选择项目、预览并导入。预览之后声明有变动时，需要重新预览。导入保存本机副本，新增和改动的规则等待逐条启用。同一份声明再次导入时，定义未变的规则保留原授权，被删掉的规则随导入移除。项目文件的提交、拉取及目录信任本身均不会启用规则。没有配置文件的旧项目可直接在设置中创建规则。

## 兼容插件示例

[Progress Board 示例市场](../examples/plugins/hooks-starter/) 是可实际安装的纯数据插件。Git 市场目录为 `examples/plugins/hooks-starter`。可以先复制到临时目录，初始化 Git 仓库并提交，再把其 `file://` 地址添加到「插件市场 → 市场来源」。安装 `Progress Board` 后，打开「配置 Progress Board → Hooks」，选择已信任项目，点击「允许此项目的进度订阅」。打开 `Progress Board` 的「工具进度」页后，在同一项目的本地会话中发送普通消息并走常规工具审批。一个仍在执行的命令可以在看板显示工具类别和阶段，返回之后更新为结束。撤销该项目的规则授权会清除看板中对应的已观察数据。

插件包根目录使用 `dfsc.hooks.json`。示例订阅按 `command` 类别筛选进度，并关联自身的状态卡动作。

```json
{
  "schemaVersion": 1,
  "hooksApiVersion": 1,
  "actions": [{ "id": "progress-board", "kind": "status-card", "view": "progress" }],
  "rules": [
    {
      "id": "command-progress",
      "on": "tool.progress",
      "match": { "category": "command" },
      "action": { "id": "plugin:dfsc-progress-board/progress-board", "params": {} }
    }
  ]
}
```

规则语法与设置和项目声明一致。插件规则关联本包的动作 ID，真实的看板由宿主渲染。用户或项目规则也可选用已安装插件声明的 `plugin:<插件 ID>/<动作 ID>`，按规则为当前项目单独启用。授权绑定到经过核验的安装回执、包指纹、规则定义与项目身份，包更新、内容变化、卸载或项目失效可使原授权失效。Progress Board 是纯数据包，不需要升级为运行时代码。示例也展示了如何声明现有的 Desktop 侧栏入口。

## 声明式事件与记录

| 事件 | 匹配字段 | 动作 | 语义 |
| --- | --- | --- | --- |
| `task.completed` | 空对象 | `local.notify`，`preset` 为 `task-finished` | 已接受的本地运行达到宿主 `desktop_task_completed` 通知条件 |
| `tool.progress` | 可选 `category`、`phase` | `plugin:<插件 ID>/<动作 ID>`，参数为空对象，动作类型为 `status-card` | 运行时真实报告的工具事件中，由宿主投影出的观察状态 |

工具类别为 `read`、`write`、`edit`、`command`、`search`、`other`。阶段为 `announced`、`updated`、`ended`，分别表示收到工具调用消息、收到运行时更新、收到结束消息。`announced` 可能早于审批和执行，短工具不保证有 `updated`。结束时的结果为 `not_executed`、`reported_error`、`returned`、`unknown`，`returned` 只表示运行时报告正常返回。完成事件使用空 payload。它和 Step Code 的 `agent_end`、`agent_settled`、Goal 及任务清单完成分别有各自的边界。历史会话、恢复回放或其他入口发出的运行时事件不会补发 Hook，首版适用范围是本机 Desktop 会话中已确认属于普通消息提交的运行。

宿主内的 v1 事件包含 `v`、`type`、`at`、`eventId`、`projectRef`、`sessionRef`、`runRef`、`seq` 和 `payload`。看板只收到 `at`、每次运行生成的不透明会话、运行及工具引用，以及类别、阶段和结束结果。执行记录按来源保存事件类型、项目引用、规则修订、动作、时间、耗时及状态。会话 ID、项目绝对路径、工具名称和参数、原始工具进度及输出、提示词、回复和凭据均不进入此接口。`updated` 表示看板已更新，`suppressed` 表示提醒被现有条件跳过，`deduplicated` 表示同轮已处理，`unsupported`、`failed` 和 `expired` 保留操作结果。

进度有节流和有界队列，面板可能显示部分记录，缺失阶段不会从历史补齐。声明式看板每个已授权项目最多保留 32 行、最长十分钟，数据仅存内存。声明式执行记录最多保留七天、500 条。配置和记录在 Desktop 隔离档案 `userData` 的 `desktop-plugins/hooks/` 内。过期或失效的事件不会重试。保留 `schemaVersion: 1`、`hooksApiVersion: 1` 与旧事件语义；原规则不获得运行时动作、回调或执行前保护。

## 注册受管处理器

只有市场包根目录的 `dfsc.hooks.json` 可以声明 `runtime`。项目 `.dfsc/hooks.json` 不接受 `runtime` 或 `actions`，不从仓库自动运行代码。运行时专用包仍需填写 `rules: []`；可以和旧状态卡声明共存，但规则、动作及权限独立。

```json
{
  "schemaVersion": 1,
  "hooksApiVersion": 1,
  "rules": [],
  "runtime": {
    "apiVersion": 1,
    "abi": "wasm-json-v1",
    "handlers": [
      {
        "id": "command-observer",
        "module": "hooks/command-observer.wasm",
        "on": "tool.finished",
        "origins": ["local"],
        "match": { "category": "command" },
        "actions": [{ "id": "publish", "kind": "panel.publish", "fields": ["category"] }]
      }
    ]
  }
}
```

- `step.plugin.json` 必须显式声明空的 `skills`、`commands`、`agents`。同包不可声明 MCP、连接、风险确认，或携带任意脚本、安装程序及其他可执行资源。声明的 WASM 是唯一可执行负载；说明、许可证和图像可按包规范交付。见 [插件编写指南](PLUGIN_AUTHORING.md)。
- 每个 `runtime` 声明 1 至 24 个处理器；处理器 ID 唯一，模块路径必须恰好为 `hooks/<处理器 ID>.wasm`。`on` 是单个事件；`origins` 非空，每个来源不得重复。`match`、`fields`、`amend` 和处理器 `actions` 可省略。每个处理器最多声明 8 项动作，动作 ID 在该处理器内唯一。未识别字段、事件、动作及版本会被拒绝；[Hook JSON Schema](plugin-schemas/dfsc.hooks.schema.json) 用于静态检查，宿主还检查安装回执、跨字段引用和实际 ABI。
- 在 DFSC 中安装独立包，再进入「插件中心 → 配置插件 → Hooks」，选择已登记并信任的项目，按处理器点击「审核授权」。有命令或 HTTP 动作时，先在「设置 → Hooks → 动作资源」建立该项目的资源，授权时逐个绑定。处理器不会继承插件的其他权限，也不会被模型、远程调用者或仓库提交代为启用。

### 事件与可见字段

运行时事件具有 `v`、`type`、`at`（毫秒时间戳）、`eventId`、`projectRef`、`sessionRef`、`origin`、`unattended`、`seq` 和 `payload`。`runRef`、`parentRunRef` 在有相应关联时才提供。引用是宿主生成的关联值，不是原始 ID、绝对路径或可调用的凭据；`seq` 只在同一运行或无运行的同一会话内排序，允许缺号。历史与恢复回放不补发。

`origins` 可声明 `local`、`queue`、`remote`、`goal`、`cron`、`workflow`、`subagent`、`external`。来源由真实运行入口认定。经用户确认的本机跨会话消息，直接交给空闲目标时属于 `local`，留在桌面队列时属于 `queue`；这次确认不代替目标项目的保护。一次调用也可能继承父级来源范围，例如子任务仍受适用的调度来源规则约束。下表是 v1 的协议集合，不表示每个事件可在每个来源发生；使用[原生执行边界探针](../Desktop/scripts/verify-hooks-runtime-boundaries.mjs)复验具体入口。

桌面队列里的草稿真正交给原生运行前仍要经过 Hook。被明确拦截的草稿留在 Desktop，可编辑、移除或手动重新发送；系统不会自动重试。

| 事件 | 语义与可能的 `payload` 键 |
| --- | --- |
| `session.opened`、`session.closed` | 活动会话的打开与关闭，`payload` 为空 |
| `prompt.beforeSubmit` | 由执行入口受理前的同步决定，`payload` 为空，不给提示词或附件 |
| `run.started`、`run.settled` | 运行开始和结算，可能有 `status`、`kind`、`elapsedMs`、`stopped` |
| `turn.started`、`turn.finished` | 运行内的回合，可能有 `turn`、`elapsedMs` |
| `context.compacted`、`context.compactionFailed` | 上下文压缩结果，可有 `status`、`kind`、`elapsedMs`，不含摘要 |
| `approval.requested`、`approval.resolved` | 审批生命周期，可能有 `toolRef` 和 `status`；请求状态是 `tool` 或 `prompt`，结算状态是 `approved`、`denied` 或 `cancelled` |
| `tool.beforeExecute` | 在真实工具执行前决定，基础字段 `category` 和可用时的 `toolRef` |
| `tool.progress`、`tool.finished` | 工具观察事件，可有 `toolRef`、`category`、`outcome`；`tool.progress` 另有 `phase`，进度可能合并 |
| `subagent.started`、`subagent.settled` | 子运行生命周期，可能有 `ref`、`status`、`kind`、`elapsedMs`、`stopped` |
| `goal.settled`、`cron.fired`、`cron.settled`、`workflow.nodeSettled`、`workflow.settled` | 对应后台任务或节点状态，可能有 `ref`、`status`、`elapsedMs`、`kind`、`stopped` |

`goal.settled` 的成功状态是 `complete`，不同于运行结算的 `completed`；其他 Goal 状态为 `blocked`、`paused`、`usage_limited`、`budget_limited`、`cleared`。Workflow 节点可报告 `completed`、`cached`、`failed`、`aborted`；整条 Workflow 可报告 `completed`、`failed`、`partial_failed`、`aborted`、`budget_exceeded`。

工具类别与阶段沿用声明式枚举。三个工具事件可用 `match.category`，只有 `tool.progress` 可用 `match.phase`。匹配器不授予可见字段。工具事件须声明且获准 `tool.name` 才在可用时收到 `payload.toolName`；获准 `tool.projectPath` 才可能收到经过项目边界检查的相对目标 `payload.projectPath`。仍不提供整个工具参数、命令原文、原始输出、提示词、模型回复、环境或凭据。不要把可选字段缺失视为确认事件已成功。

### 输入、状态与决定

WASM 和本地脚本每次接收一份 UTF-8 JSON `{ "event": { ... }, "state": {} }`。在 [JSON Schema](plugin-schemas/dfsc.hooks.schema.json) 中对应 `definitions.runtimeInput`、`definitions.runtimeObservationOutput` 和 `definitions.runtimePolicyOutput`。任意状态与动作参数均为最多 12 个键的扁平记录，支持 `null`、布尔值、绝对值不超过十亿的整数、最长 320 个 UTF-16 代码单元且无控制字符及规定的双向格式控制符的字符串。键为小写 ID；不接受嵌套对象或数组。项目相对路径的宿主上限是 1,024 个 UTF-16 代码单元。JSON Schema 的 `maxLength` 按 Unicode 码点计算，含补充字符的字符串通过静态校验后仍须满足宿主的代码单元上限。

- **观察**：返回 `{}` 即不做事。可返回 `state` 覆盖该授权的宿主内存状态，省略时保留；`{ "state": {} }` 清空。状态限当前项目和处理器授权，不是磁盘存储。观察回调不会阻塞或改变会话。
- **异步自动化**：观察响应还可返回最多四个不同的 `{ "id": "...", "params": {} }`。ID 必须是该处理器已声明的动作；参数只接受该动作允许的键。动作排队后再校验授权与资源，不保证交付、不重试，也不把动作结果再次传给处理器。
- **执行前保护**：仅 `prompt.beforeSubmit` 和 `tool.beforeExecute` 可返回同步决定；输入 `state` 永远为空，响应不接受状态或动作。可用 `{ "decision": { "kind": "continue" } }`、`block` 或 `require-confirmation`（后两者可带 `reason` ID）。没有 `allow`；`continue` 不提升 Step 权限，不替代原审批。`reason` 不是任意展示文案或审批授权。
- **有限改参**：只有 `tool.beforeExecute`、显式匹配 `write` 或 `edit` 类别且授权 `tool.projectPath` 时，才能声明 `"amend": ["tool.projectPath"]`，返回 `{ "decision": { "kind": "amend", "changes": { "path": "reports/checked.txt" } } }`。原调用必须已有可识别的项目相对目标；不能修改工具身份、提示词、命令、目录、网络目的或其他参数。宿主/Step 重新检查最终调用；重复改写同一字段或非法目标会阻断，已有审批不能绕过。需要确认但无人可答时，不执行。

已配置的外部连接器直接委托运行时，未被 Hook 改参且未被 Hook 要求确认的 Step 原生审批，仍可由原有的人类所有者处理，或按现有审批委托配置处理。`external` 对 Hooks 仍标记为 `unattended`；该渠道不能确认 Hook 要求确认的操作，也不能确认被 Hook 改参的调用。转发原生审批不授予额外权限。

从本机界面明确启动、恢复或重新激活的独立 Goal，仍可由当前本机操作者处理未被 Hook 改动的 Step 原生逐次确认。对 Hooks，它始终是 `origin: "goal"`、`unattended: true`；这不会为 Hook 追加的确认提供审批渠道，也不会让自动恢复、远端或混合来源继承本机权限。

### WASM ABI

交付普通 `wasm32` 模块，不导入 WASI 或任何宿主函数，不含 start section。只用一份模块自有、显式声明上限的非共享线性内存，起始至少 1 页、上限不超过 128 页（8 MiB）；将其导出为 `memory`。模块最多 256 KiB，输入最多 16 KiB，返回非空 UTF-8 JSON 最多 8 KiB。每次回调在新实例运行，执行时间和并发均有限。不能从模块直接访问进程、文件、网络、凭据、Step 或 Electron；不加载第三方前端。

| 导出 | ABI |
| --- | --- |
| `dfsc_alloc` | `(inputLength: i32) -> i32`，返回宿主写入输入字节的地址 |
| `dfsc_hook` | `(inputPointer: i32, inputLength: i32) -> i64`，返回 `(outputPointer << 32) \| outputLength`（两个无符号 32 位整数） |

输入与返回字节必须在各自访问时的内存范围内，长度不含结束符。例如，上面的 `command-observer` 已按工具类别匹配，下面的最小 WAT 模块因此可返回固定的结构化字段：返回地址 `16384`、长度 `62`，和输入缓冲区分开。将它编译为 `hooks/command-observer.wasm`；不要把 WAT 源码作为安装负载交付。

```wat
(module
  (memory (export "memory") 1 1)
  (func (export "dfsc_alloc") (param i32) (result i32)
    (i32.const 0))
  (func (export "dfsc_hook") (param i32 i32) (result i64)
    (i64.const 0x000040000000003e))
  (data (i32.const 16384) "{\"actions\":[{\"id\":\"publish\",\"params\":{\"category\":\"command\"}}]}"))
```

### 宿主动作与另外两种用法

| 动作 `kind` | 用户授权与效果 |
| --- | --- |
| `panel.publish` | 仅市场包处理器。将声明的结构化字段呈现在插件工作区「处理器输出」；项目和包之间隔离。数据在内存中，最长十分钟；不能注入 HTML |
| `local.notify` | 固定文案，参数必须为空；遵循桌面通知条件与去重。`requested` 不等于已出现系统横幅 |
| `artifact.emit` | 仅写入 Desktop 档案的 `desktop-plugins/hooks/artifacts/`，每个授权动作保留最新有界 JSON；不接受文件名或目录参数，不写项目原文件 |
| `command.runRecipe` | 用户绑定同一项目的固定可执行文件和最多 24 个固定参数，每个参数最多 1,024 个 UTF-16 代码单元。Windows 实际命令行（含可执行文件、引号转义和结尾空字符）不得超过 32,767 个 UTF-16 代码单元。配方在项目目录以本机用户权限运行，不经 Shell 拼接，插件不能传入参数或取得输出。配方仍可能执行所信任的项目代码 |
| `http.postProfile` | 用户绑定同一项目的固定 POST 目的地及允许字段。接受默认端口的公共 HTTPS，或显式 `127.0.0.1` / `::1` 回环；不使用 URL 凭据、查询参数、片段、重定向或宿主账户，最多发送 4 KiB JSON，不把响应正文给处理器 |

**固定测试配方。** 将以下处理器作为另一独立包的 `runtime.handlers` 项，建立并审核一个固定测试配方后，在授权时绑定动作 `run-tests`。本地编辑结束才观察到事件；若只想在工具正常返回后运行，模块先检查 `event.payload.outcome === "returned"`，再返回 `{"actions":[{"id":"run-tests","params":{}}]}`；其他情况返回 `{}`。不要直接把事件字段拼接成命令。运行结果在「设置 → Hooks」的活动里查看。

宿主把与授权 SHA-256 一致的入口文件复制到应用的单次执行目录，启动该副本，工作目录仍是原项目根目录。请选择不依赖入口文件原位置或同目录文件的配方：不会一同复制 DLL、资源或扩展属性。系统隔离标记（Windows `Zone.Identifier`、macOS `com.apple.quarantine`）在授权和启动前均会拒绝；不会改动原文件。这不等同于操作系统沙箱，也不保证副本继承原路径上的系统策略。

```json
{
  "id": "after-edit",
  "module": "hooks/after-edit.wasm",
  "on": "tool.finished",
  "origins": ["local"],
  "match": { "category": "edit" },
  "actions": [{ "id": "run-tests", "kind": "command.runRecipe", "fields": [] }]
}
```

**项目保护。** 独立包的处理器可以针对已授权的项目相对路径返回 `block` 或请求确认。下面的例子在本地和子代理的 `write` 执行前检查；如果 `event.payload.projectPath` 是 `notes/protected.txt`，返回 `{"decision":{"kind":"block","reason":"protected-path"}}`，否则返回 `{"decision":{"kind":"continue"}}`。若策略必须依赖目标路径，请显式决定路径缺失时如何处理，不能用 `continue` 假装检查成功。要覆盖 `edit`，为它另建处理器或使用不限类别的保护并在模块内判断。通过正常 Step 权限的正向对照和实际文件未写入的负向对照验收，不用观察到 `announced` 代替执行前拦截。

```json
{
  "id": "protect-notes",
  "module": "hooks/protect-notes.wasm",
  "on": "tool.beforeExecute",
  "origins": ["local", "subagent"],
  "match": { "category": "write" },
  "fields": ["tool.projectPath"]
}
```

## 可信本地脚本

只从「设置 → Hooks → 可信本地脚本」发起。配置事件、来源、匹配、可见字段和允许的动作，选择本机 `.cjs` 文件，再审核项目、路径、SHA-256、解释器、固定参数及动作绑定。脚本是 UTF-8 CommonJS，最多 128 KiB，由客户端随包 Node.js 每次启动一次，在临时工作目录中读取标准输入的一份 JSON，向标准输出仅写一份相同协议的响应。不能把调试日志混入 stdout；本地脚本没有插件的 `panel.publish` 接口。脚本不会自动加载项目的 `node_modules`。下面是可选择的本地 `prompt.beforeSubmit` 合成策略，只演示如何对已配置来源加确认，不读取提示词。

```js
const chunks = [];
process.stdin.on('data', chunk => chunks.push(chunk));
process.stdin.on('end', () => {
  const { event } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  process.stdout.write(JSON.stringify({
    decision: event.unattended ? { kind: 'block' } : { kind: 'require-confirmation' },
  }));
});
```

**可信脚本不是 OS 沙箱**。它可以使用本机用户已有的文件和网络权限；减小继承环境、隔离工作目录和限时不等于限制这些权限。请只选择你已审核的脚本。内容、解释器或固定参数变化需要重新审核；关闭授权不能撤回已完成的本机或网络副作用。市场包和项目导入不会自动注册此类脚本。

## 强制保护、停用与审计

只有同步处理器能由用户选为「强制保护」。匹配时，不可用、超时、无可验证执行点或失效的强制保护会拒绝操作，不会假装放行；普通增强在不可用时不会提供额外保护，原 Step 权限仍生效。安装实例、内容指纹、处理器范围与项目绑定；更新、卸载或脚本变化使代码不可用时，旧强制保护继续覆盖原有范围。重新授权同范围的有效版本，或在「设置 → Hooks → 事件处理器与保护」明确关闭该项。即使项目离线，也可以按确认框中的项目引用撤销原保护，不必重新授予执行权限。若更新改变了命中范围，检查并单独关闭不再需要的旧保护。

Desktop 创建的任务工作树，在会话与工作树的持久绑定验证通过后，继承登记项目的规则、处理器授权和强制保护；工作树不是新的授权项目。`tool.projectPath` 和 `write`／`edit` 改参以该任务实际工作树为边界；`command.runRecipe` 仍只在授权时的登记项目根目录运行。普通 Git 工作树不会因共享 Git 元数据自动取得授权。

停用、撤权或移除项目会取消未完成的处理及待投递动作；撤权收回对应的面板和内存状态。移除项目只取消该项目的运行时 Hook 和待用执行许可，不清除其他项目的运行时面板。已打开的普通会话可作为独立会话继续使用。Desktop 管理的任务工作树不会退成无保护的独立会话：原项目移除、持久绑定缺失或身份不匹配时，不受理新的提交。重新登记需要重新授权，即使是离线后恢复的同一目录；旧运行也不会继承新登记的授权。

应用在替换或移除插件前会取消执行中的 Hook，并等待相关进程退出。Windows 上确认不了原 Job 中的进程均已退出时，本次应用运行期间会阻止后续插件替换与移除；不要把启动器退出或会话变为空闲当作确认。若遇到此问题，请保留诊断信息，重启系统后再检查。Job 验证的是该 Job 的进程退出，不是可信本地脚本或配方的沙箱。

显式停止运行会取消未完成的处理、待投递动作及未使用的执行许可。若随后收到同一已知运行的权威终态（包括该运行关联的原生 Goal 暂停结果），仍可交给已授权的社区 WASM，仅更新内存状态或插件面板。停止后的终态不会启动可信本地脚本、命令配方、HTTP 请求、通知或报告写入。不会补发历史事件，也不会撤回已完成的副作用。Remote 在同一会话的运行中接管或交还时，原有待确认请求和未使用的许可失效；后续调用仍按当前所有者和实际来源重新检查。

运行时活动保存事件、来源、项目引用、处理器/动作、状态及耗时，不记录原始调用参数或脚本输出，最多保留七天、400 条。和旧声明式规则一样，这些配置和记录位于隔离档案的 `desktop-plugins/hooks/` 内。

## 复验步骤

安装依赖，使用固定 Step Code `5309624e5deff3d8fee031f0853fe7e07bc68801` 和 `patches/v018/` 暂存运行时。随后在 `Desktop/` 运行检查。参见 [Windows 源码构建](../README.zh-CN.md#从源码构建)和 [macOS 构建及验收](MACOS.md)。

```powershell
corepack pnpm typecheck
corepack pnpm build
node ../scripts/ci-protocol.mjs
node scripts/verify-hooks-electron.mjs
node scripts/verify-hooks-runtime-boundaries.mjs
node scripts/verify-hooks-runtime-electron.mjs
node scripts/verify-hooks-upgrade-electron.mjs
node scripts/verify-task-workspace-hooks.mjs
node scripts/verify-launch-modes.mjs
node scripts/verify-interface-preferences.mjs
```

原生边界探针直接调用固定 Step Code 的 RPC，使用本地模拟模型，不安装插件。Electron 验收脚本在一次性档案和隔离的 Git 市场内，验证兼容的声明式路径、独立包的观察/自动化/同步干预、可信脚本、任务工作树继承及撤权，以及兼容包替换后的重授权。`node scripts/verify-hooks-runtime-ui.mjs` 另用 Chromium 夹具检查设置和授权界面，不代替安装验收。Windows 需安装 Git for Windows，其中的 Bash 用于验证真实 Step `run_command` 进度。原生探针与 Electron 脚本默认各自输出至 `Desktop/test-results/`；若指定 `DESKTOP_VERIFY_OUTPUT` 和 `DESKTOP_TEST_SCRATCH`，每次运行用不同路径。

Windows 解包候选用相同入口复验，不运行安装器。将 `$candidateDirectory` 设为本机配置的构建输出根目录下尚未创建的绝对路径。

```powershell
node scripts/package-verification.mjs $candidateDirectory --dir
$env:DESKTOP_VERIFY_EXE = Join-Path $candidateDirectory 'package\win-unpacked\Desktop for Step Code.exe'
node scripts/verify-hooks-electron.mjs
node scripts/verify-hooks-runtime-boundaries.mjs
node scripts/verify-hooks-runtime-electron.mjs
node scripts/verify-hooks-upgrade-electron.mjs
node scripts/verify-task-workspace-hooks.mjs
node scripts/verify-launch-modes.mjs
node scripts/verify-interface-preferences.mjs
Remove-Item Env:DESKTOP_VERIFY_EXE
```

macOS 的源码及打包检查由各平台门槛分别记录，参见 [CI 验收分组](CI.md#macos-apple-silicon-preview)。脚本观察原生通知发送请求，不验证系统横幅可见性或点击。正式安装升级、线上账号和公开市场仍需各自的隔离环境。
