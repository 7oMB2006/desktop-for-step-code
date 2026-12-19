# 文本整理台：独立插件投稿示范

这是把 DFSC 公开骨架当作普通作者工具使用的完整源码目录。
不是 BVR，不增加宿主特例，不冒充已上架的第三方作品。
整个目录可独立复制到自己的项目；运行插件本身不需要 npm 安装依赖。

## 实际安装效果

下面是首版使用隔离 DFSC 开发构建的配置截图。当前包还提供独立的文本整理页面，
可从「前端」标签在会话右栏与独窗打开。开发构建不代表正式版已发布。

![真实配置界面](screenshots/configuration.png)

[发现页](screenshots/discovery.png) · [作者说明](screenshots/guide.png) ·
[深色窄布局](screenshots/configuration-dark-narrow.png)

## 本地安装

需要已包含 `frontends` 契约的 DFSC 构建。包内页面无需 Node.js 或本地服务；
使用 MCP 时本机 PATH 仍须有 Node.js 22+。

1. 打开「插件 → 市场来源 → 添加市场」。
2. 填入**本 README 所在目录的绝对路径**，不是其下的 `plugins` 目录。
3. 在「发现」安装「文本整理台」。
4. 在详情的「前端」标签选择右栏或独窗，粘贴文本，设置清单参数并点击「整理」。
5. 使用 MCP 时，仍从「配置」保存并重启会话，再运行 `/tidy-text` 或请求调用工具。

右栏与独窗的草稿和参数各自独立，也不会读写 MCP 的已保存设置。
本地市场添加时保存来源快照，旧版本不会因本工作区文件变化自动更新。
市场仅用于本地验证；直接使用页面不发起模型请求，会话仍可能产生常规模型用量。

## 源码地图

```text
.step-plugin/marketplace.json       本地测试市场
plugins/text-workbench/
  step.plugin.json                 原生身份、MCP、技能和命令
  dfsc.plugin.json                 作者、许可证与文档页签
  dfsc.settings.json               宿主自动生成的设置表单
  assets/icon.png                  原创本地图标
  docs/GUIDE.md                    安装后显示的作者说明
  docs/SETTINGS.md                 包内相对导航
  frontend/index.html              作者页面：右栏和独窗
  frontend/text.mjs                页面与 MCP 共用的纯文本逻辑
  frontend/vendor/                 离线解析器、图标与第三方许可
  server/configuration.mjs         公开 starter 的配置读取器原样副本
  server/protocol.mjs              小型 stdio MCP 协议层
  server/stdio.mjs                 仅标准输入/输出，不开端口
  commands/tidy-text.md            提示命令
  skills/text-workbench/SKILL.md    工具使用边界
tests/                             纯 Node 测试与隔离验收脚本
submission/                        投稿准备清单，不是已提交的 PR
```

## 开发检查

```sh
npm test
npm run icon
npm run lock
```

安装、运行和常规测试无需下载 npm 依赖。更新解析器或图标版本时，
可以用有其锁定开发依赖的 DFSC `Desktop` 目录重新生成随包资源：
`node scripts/bundle-frontend.mjs <Desktop 的绝对路径>`，之后再运行 `npm run lock`。
`source-lock.json` 只记录本地包文件的 SHA-256，
**不能替代公开投稿要求的真实 Git 提交 SHA**。

配置读取器复制自骨架 `config-starter/server/configuration.mjs`，
保持原样，不在插件里绕过来源、哈希、修订或撤销检查。
其原作者版权保留在插件 LICENSE 中，其余示例代码与原创图标同为 MIT。
页面在独立的沙箱渲染进程运行，不注入 DFSC 的主界面，不访问宿主账户、配置、
会话、文件或网络。页面关闭时不保留草稿。

投稿前按 [投稿清单](submission/CHECKLIST.md)准备独立仓库、
锁定提交和社区材料。未公开前省略 GitHub、视频和 Star，不填虚构信息。

本轮实际验收与宿主通用入口修复见 [验收记录](VERIFICATION.md)。
