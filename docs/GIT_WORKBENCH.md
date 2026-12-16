# 项目 Git 工作台与 GitHub 插件

从侧栏的项目分支按钮或项目菜单打开 Git 工作台。工作台按实际 checkout 读取工作树、索引、当前分支和上游。右栏「变更」继续提供按轮差异与基线比较。

## 本机 Git

- 工作区页分别显示冲突、已暂存、未暂存和未跟踪文件。一个文件可以同时出现在暂存和未暂存列表。对可以确定位置的文本块，可以分别暂存和取消暂存。
- 提交预览列出即将提交的索引内容、作者、分支和 tree。查看索引内已有的改动后，再确认提交。索引、HEAD 或工作树相关状态在预览后改变时，重新生成预览。
- 从「分支与同步」创建或切换分支，并选择远端执行 fetch、快进 pull 或普通 push。关联 worktree 列表显示分支的实际占用位置。本机 Git 使用已经配置的提交作者和 HTTPS 或 SSH 推送方式。
- 「历史」提供开发图和提交列表。图的连线取自 commit 对象中的父提交。分支和标签来自当前 refs。浅克隆中缺失的父提交显示为边界。可用的 GitHub PR 标记来自已经核实的 head 或合并 SHA。
- 「设置 → Git」保存全局模板和项目覆盖。当前表单输入优先于模板。创建操作遵守 Git 规则、仓库 hooks 和服务端限制。常见仓库工作说明会显示其文件名，PR 表单优先预填仓库自带的 PR 正文模板。新启动的 Agent 也可以读取当前项目的模板建议。

## GitHub

从社区市场安装 GitHub，再进入「设置 → GitHub」连接目标账户。GitHub.com API 连接使用该设备操作系统保护的凭据。账户、项目默认和会话覆盖各有独立状态。界面分别显示 API 账户、本机 Git 提交作者和已配置的推送方式。

GitHub 工作区可读取 Issue、PR、评审、精确 head 的 checks、Actions job 和 Release。使用已推送的明确 head 创建草稿 PR。请求确认时会列出账户、仓库和操作目标。合并预览和执行前复核使用同一套必需检查证据，区分通过、进行中、失败、未配置和无法核实。状态变化需要重新确认。合并请求把预期 head SHA 交给 GitHub，由 GitHub 执行最终保护规则。对超时或其他结果未明的操作，在「操作记录」执行结果核查。

Release 草稿、附件和发布使用远端已有 tag 及解析后的目标提交。发布还需要验证适用的 tag 保护。Release 附件在选择、预览、发送时核对名称、大小和 SHA-256。连接撤销在本机会立即生效，在 GitHub 的令牌管理页可以撤销远端授权。

## 验证

Windows x64 和 macOS Apple Silicon 请按仓库的原生构建流程准备 runtime 和 Desktop。两条 Electron 验收已经纳入各平台的 interface 清单，以隔离 profile、临时 Git 仓库和模拟 GitHub 响应运行。

- `node scripts/verify-git-workbench.mjs` 通过正常项目入口检查索引、确认、双 worktree、分支、同步和历史。
- `node scripts/verify-github-workspace.mjs` 检查插件状态、项目入口、精确 job、写入预览和结果核查。
- 对同一提交的候选包，用 `DESKTOP_VERIFY_EXE` 指定实际包内可执行文件重跑相同两项。市场仓库的 `integration/verify-dfsc-github.mjs` 另验证包内真实市场安装、设置跨重启保留和卸载。

真实 GitHub 验收需要单独授权的测试仓库与账号。记录源码及包的提交、架构、真实远端 head、被核实的 tag SHA 和最终 Release。保留 Windows 和 macOS 两份结果。
