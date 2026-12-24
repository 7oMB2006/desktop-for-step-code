# v030：交给 Mac 侧的原生验收

状态：Windows 侧只完成路径与契约核对，未在 Mac 上构建、启动或安装。ACP 由百工单独负责。
继续保留默认 `v018`。先用隔离的 Apple Silicon 环境验证，不改日用安装、凭据或资料。

## 源码与测试

- 对齐 [.github/actions/setup-macos](../../.github/actions/setup-macos/action.yml) 的 Node 24.16.0，
  固定公开提交 `ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239`，不是官方 CLI 二进制等价声明。
  `ed51cf5d0a025f3d7866813519598bd7644e9b5e` 是 Windows 12 层重放结果，不是 Mac 的预期树。
  单独记录 Darwin 补丁、重放后树、源码摘要、暂存清单、CLI 和应用摘要。不要绕开 Windows x64 限制、
  引入 Windows Job 辅助程序或直接切全局默认。核对获取、补丁、构建、暂存和包内身份一致。
- 现有 Mac 工作流的 51 条测试路径中，Windows 新树缺两条。恢复
  `test/shell-process-tree-darwin.test.ts` 的原生覆盖，核实原 `desktop-darwin-process-tree`
  的行为：同组和脱组后代均退出，无关进程存活。将 `test/desktop-ultra.test.ts` 对应到
  coding-agent 和 providers 各自的 `test/max-thinking.test.ts`，补验 `ultra: null` 不可选。
  逐文件核对实际收集结果、失败和条件跳过，不能只看命令退出码。
- [包验证](../../Desktop/scripts/verify-macos-package.mjs) 要求的 `desktop-auto-resume-origin`
  与 `desktop-session-import` 不在 Windows v030 的 27 个 ID 中。以旧会话导入、重开和自动续跑来源
  的正反例证明等效后再更新声明及断言，保留 Cron 验证，不要补空标记。

## 原生验收与回传

1. 分开验证源码入口和打包入口，保留各自必跑项。证明独立 CLI 启动、重启和退出，显式请求
   Resident 必须被拒绝。后台任务可读日志、自然退出可见、无可信控制能力时拒绝主动 Stop。
2. 验证打包应用权限、签名、启动、Hooks、Cron 和会话读写。安装试验另行授权后，在专用环境
   由上一公开稳定版升级；冻结旧资料，保留升级后副本，回退只恢复旧快照，不能用旧版写新资料。
3. 回传 Desktop SHA 与本地差异、系统及架构、源码与包身份、命令、逐项报告、跳过理由和未验项。
   在同一冻结版本完成双端联调前，不将 Windows 演练视作 Mac 或正式发布通过。
