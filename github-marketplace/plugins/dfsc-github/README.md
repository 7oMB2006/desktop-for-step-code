# GitHub

在 DFSC 项目中查看 GitHub Issue、PR、评审和检查，并在确认后执行 PR、Actions 与 Release 操作。
这是旧版 GitHub 市场资源包。新版 DFSC 已内置代码协作，无需安装本包。安装或卸载本包不会切换已迁移的内置集成。

## 开始使用

1. 在新版 DFSC 的「设置 → 集成 → GitHub」启用 GitHub。
2. 连接账户。建议使用仅授权所需仓库的细粒度 GitHub.com 令牌。也可按用户名导入本机 `gh` 凭据，或使用可信 OAuth App 客户端 ID 进行浏览器设备授权（请求 `repo` 权限，含私有仓库读写）。导入会复制现有凭据到本机加密存储，不切换 `gh` 当前账户。
3. 在项目 Git 工作台查看当前提交关联的 PR 与检查。也可从项目或已保存的项目会话打开「GitHub 工作区」。检查选定的远端、目标仓库和 API 账户。项目默认账户可由当前会话覆盖。
4. 账户可设置工作台提交署名，也可只覆盖下一次提交。HTTPS／SSH 推送仍使用本机 Git 凭据，切换 API 账户不保证切换推送账户。PR 需要先由本地 Git 推送选定的分支。合并前核对待合并的 head，发版前核对远端现有 tag、目标提交、发布类型与附件。

按操作选择 GitHub 仓库权限。只读使用相关仓库的读权限。PR 与评审写入需要 Pull requests 写权限，指定 Actions 重跑需要 Actions 写权限，合并与 Release 写入需要 Contents 写权限。按组织和仓库要求配置其余权限。
[权限表](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens)

## 数据与停用

市场资源只有清单、说明、图标和许可证。图标使用 [GitHub Octicons 的 mark-github-16](https://github.com/primer/octicons/blob/main/icons/mark-github-16.svg)（MIT）。DFSC 主进程负责 GitHub.com API 请求、连接和确认。主机向 GitHub 发送查询对象以及你确认的内容，包括所选 Release 附件。GitHub Actions 用量按仓库与账户计费规则计算。

在 GitHub 账户设置中断开连接会移除本机保存的连接凭据。在 GitHub 撤销令牌可取消上游授权。可以从插件中心卸载 GitHub。
