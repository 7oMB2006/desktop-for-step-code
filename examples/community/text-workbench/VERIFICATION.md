# 本地验收记录

样例首次验收日期：2026-12-05（Australia/Perth），版本 `0.2.0`。
下述记录来自开发工作树，使用本地测试市场和隔离 Windows Electron，不代表本分支或公开市场的发版验收。

## 已通过

- `npm test`：15 项通过，包括纯文本处理、逐项配置、Unicode、实际 stdio、
  随包前端入口和解析器、资源许可、原始字节哈希。公开配置读取器原样保留。
- 真实宿主：从本地市场安装到空白测试配置；在已打开会话的右栏与普通独窗中
  输入多行文字、选择参数、整理、预览与选中 Markdown 原文。两处可独立编辑与关闭，
  重开是空白草稿，操作不会改变 MCP 配置。已检查明暗主题、344px 独窗、聚焦边框、
  超长输入、预览中不激活链接、图片和 HTML，以及卸载后收回两个页面。
- 真实 MCP/Skill：原生配置保存，在会话重启后实际连接两个工具，验证安装文档、
  `/tidy-text` 和只读 Skill 正文。已安装 stdio 工具用同一文本和参数得到同样的 Markdown，
  配置改动后旧进程发现修订变化并拒绝调用，新进程读取新配置。停用服务保留 Skill，
  卸载清除资源并撤销配置绑定。
- 「发现」页打开已安装插件的配置仍使用安装实例引用；它是通用宿主行为，
  无 `text-workbench` 专用分支。

测试输入是 `' Zebra\n\n**Alpha**\nZebra\n   Bravo '`。标题 `Sprint notes`，
待办清单、字符升序、最多 3 条、合并重复行。两处页面和已安装 MCP 的原文逐字一致：

```markdown
## Sprint notes

- [ ] **Alpha**
- [ ] Bravo
- [ ] Zebra
```

## 复跑

```powershell
npm test
```

前端运行 DFSC 的 `Desktop/scripts/verify-plugin-frontends.mjs --text-workbench`。
MCP/Skill 运行本目录的 `tests/dfsc-acceptance.mjs`，以绝对路径传入 `--desktop`、
`--main`（同目录应有匹配的 `runtime/`）和 `--output`（不存在的新目录）。
完整命令、构建和本轮报告路径在 DFSC 的 `docs/VERIFICATION.md`。
本目录的 `screenshots/` 是 `0.1.0` 配置演练原图，不是本轮前端截图。

## 验收边界

页面不启动 WebUI 服务，不接入 Broker，不新增宿主权限。验收使用 Playwright
输入多行文字并检查原文选择，没有读写系统剪贴板，未验证系统级粘贴或复制快捷键。
未调用真实聊天模型或账户，也未验证公开收录、旧安装升级或 macOS。
`source-lock.json` 只记录本地原始字节，不是公开市场锁或 Git 提交证明。
