# Desktop Hooks v1

在已登记且已信任的项目中，Hooks 可以根据本地会话的事件请求系统提醒，或把工具进度送到插件面板。规则、启用状态和执行记录均由 Desktop 主进程管理。插件通过现有市场安装，在自己的详情页请求特定项目的授权。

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

## 插件接入示例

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

规则语法与设置和项目声明一致。插件规则关联本包的动作 ID，真实的看板由宿主渲染。用户或项目规则也可选用已安装插件声明的 `plugin:<插件 ID>/<动作 ID>`，按规则为当前项目单独启用。市场安装与 Hook 授权分开。授权绑定到经过核验的安装回执、包指纹、规则定义与项目身份，包更新、内容变化、卸载或项目失效可使原授权失效。插件包按纯数据清单校验，`step.plugin.json` 的 `skills`、`commands` 和 `agents` 应显式为空，包内不可声明 MCP、连接、确认升级或可执行资源。示例也展示了如何声明现有的 Desktop 侧栏入口。参见 [插件编写指南](PLUGIN_AUTHORING.md) 和 [Hook JSON Schema](plugin-schemas/dfsc.hooks.schema.json)。

## 事件、动作与记录

| 事件 | 匹配字段 | 动作 | 语义 |
| --- | --- | --- | --- |
| `task.completed` | 空对象 | `local.notify`，`preset` 为 `task-finished` | 已接受的本地运行达到宿主 `desktop_task_completed` 通知条件 |
| `tool.progress` | 可选 `category`、`phase` | `plugin:<插件 ID>/<动作 ID>`，参数为空对象，动作类型为 `status-card` | 运行时真实报告的工具事件中，由宿主投影出的观察状态 |

工具类别为 `read`、`write`、`edit`、`command`、`search`、`other`。阶段为 `announced`、`updated`、`ended`，分别表示收到工具调用消息、收到运行时更新、收到结束消息。`announced` 可能早于审批和执行，短工具不保证有 `updated`。结束时的结果为 `not_executed`、`reported_error`、`returned`、`unknown`，`returned` 只表示运行时报告正常返回。完成事件使用空 payload。它和 Step Code 的 `agent_end`、`agent_settled`、Goal 及任务清单完成分别有各自的边界。历史会话、恢复回放或其他入口发出的运行时事件不会补发 Hook，首版适用范围是本机 Desktop 会话中已确认属于普通消息提交的运行。

宿主内的 v1 事件包含 `v`、`type`、`at`、`eventId`、`projectRef`、`sessionRef`、`runRef`、`seq` 和 `payload`。看板只收到 `at`、每次运行生成的不透明会话、运行及工具引用，以及类别、阶段和结束结果。执行记录按来源保存事件类型、项目引用、规则修订、动作、时间、耗时及状态。会话 ID、项目绝对路径、工具名称和参数、原始工具进度及输出、提示词、回复和凭据均不进入此接口。`updated` 表示看板已更新，`suppressed` 表示提醒被现有条件跳过，`deduplicated` 表示同轮已处理，`unsupported`、`failed` 和 `expired` 保留操作结果。

进度有节流和有界队列，面板可能显示部分记录，缺失阶段不会从历史补齐。当前看板每个已授权项目最多保留 32 行、最长十分钟，数据仅存内存。执行记录最多保留七天、500 条。配置和记录在 Desktop 隔离档案 `userData` 的 `desktop-plugins/hooks/` 内。Hook 动作与会话执行分开调度，过期或失效的事件不会重试。首版仅接受 `schemaVersion: 1` 与 `hooksApiVersion: 1`，未知字段、动作和文件版本应先更新声明或宿主。公开操作面只包含本地提醒和宿主状态卡，没有任意命令、网络、工具调用、改写、拦截或审批接口。

## Windows 接手验证

在本分支安装依赖，使用固定 Step Code `5309624e5deff3d8fee031f0853fe7e07bc68801` 和 `patches/v018/` 暂存运行时并构建。随后在 `Desktop/` 的 PowerShell 依次运行检查。 [Windows 源码构建](../README.zh-CN.md#从源码构建)

```powershell
corepack pnpm typecheck
corepack pnpm test
node scripts/verify-hooks-electron.mjs
```

脚本使用临时档案、真实暂存运行时、本地模拟模型和本地 Git 市场。需安装 Git for Windows，其中的 Bash 用于测试真实 Step `run_command` 进度。默认结果写入 `Desktop/test-results/hooks-electron/`，可通过 `DESKTOP_VERIFY_OUTPUT` 和 `DESKTOP_TEST_SCRATCH` 指向本机允许的目录。

构建待交接的 Windows 候选后，在 `Desktop/` 用同一入口复验。将 `$candidateDirectory` 设为本机配置的构建输出根目录下尚未创建的绝对路径。

```powershell
node scripts/package-verification.mjs $candidateDirectory --dir
$env:DESKTOP_VERIFY_EXE = Join-Path $candidateDirectory 'package\win-unpacked\Desktop for Step Code.exe'
node scripts/verify-hooks-electron.mjs
Remove-Item Env:DESKTOP_VERIFY_EXE
```

脚本在原生通知发送边界观察请求。系统横幅可见性、通知中心点击和安装身份由 Windows 人工验收；线上账号及市场需要各自的真实环境。
