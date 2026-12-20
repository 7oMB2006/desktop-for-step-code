# SSH 远程工作区

SSH 工作区是 **DFSC 桌面 → SSH → 远端 Step Code**。它不使用手机 URL，也不连接远端的 DFSC 窗口。选中的项目、Step Code 会话、文件、Git 和终端都在远端。桌面只保存已核验的主机记录、导航 ID 和待核对的操作 ID 等元数据；不会同步本地项目、聊天历史或模型凭据。

```mermaid
flowchart LR
    W["Windows DFSC：选择主机 / 项目 / 会话"] -->|"已固定主机密钥的 SSH"| B["远端用户级桥接"]
    B -->|"私有 Unix socket"| S["远端常驻宿主"]
    S --> R["Step Code：会话 / 流式输出 / 审批"]
    S --> P["登记的项目：文件 / Git / PTY"]
    W -.->|"用户明确开启：本机回环到远端回环"| H["远端开发服务器"]
```

## 首次使用

从侧栏底部的 **SSH 工作区** 添加设备。可以手填地址，或点击 **从 SSH 配置选择**。候选只来自本机 `~/.ssh/config` 的简单直连条目；不会运行 `Match exec`、读取 `Include`、执行代理指令或自动信任设备。保存前核对实际地址、用户名、端口、私钥引用和独立取得的主机指纹。当前支持 SSH agent 或无需交互的公钥；不接管个人 SSH 配置。

保存后按远端的实际情况选择：

- **首次安装**：点击 **检查宿主安装**。客户端附有匹配平台包时，填写第一个已存在的远端项目绝对路径，核对设备后点 **确认安装并启动**。客户端用固定主机密钥的 SSH 上传自带 Node 的压缩包，两端核对内置 SHA-256。远端需要普通用户、POSIX shell、tar 以及 `sha256sum`（Linux）或 `shasum`（macOS），不需要从网络下载依赖。不装系统服务。没有对应平台包时停止，不在线拉取未知代码。
- **手工部署**：直接连接原宿主。旧宿主仍按原配置和进程管理方式运行，不允许通过登记项目或安装新包突破其目录清单。手工部署步骤见下文。
- **已经受管**：显式连接会复用或启动宿主。管理设备时可进入 **添加远端项目**，在用户主目录下选择并登记目录。不登记主目录本身、隐藏目录、符号链接或私有宿主路径；最多 32 项。目录选择器只列出直接子目录，超出列表可手填规范路径。管理连接能看到目录名，文件预览仍限定在已登记的项目内。

远端模型使用这个宿主自己的 `~/.local/share/dfsc-ssh/profile`，**不自动继承** Windows、Mac 日用 DFSC 或 Codex 的账号。首次使用先在远端可信终端进入项目目录，执行下方登录命令，把最后一行中的两处 `$base/runtime` 改为 `$base/current`。聊天输入区显示远端运行时报告的提供商与模型（可用时）；这不代表账号已验证或余额可用。

读取远端项目后，左栏将它们与本机项目并列。文件夹右下角的小地球标识远端项目，右侧显示主机名。悬停或聚焦项目可查看会话数、连接状态和远端路径，点击主机名可管理对应设备。尚未列出项目的设备保留单独入口。点击会话切换，项目旁的加号在对应设备新建会话。顶部显示主机和会话，输入框上方显示当前设备和项目，提供返回本机、管理设备和断开连接的入口。

在 Windows 的 SSH 会话里，「新建会话」或 `Ctrl+N` 在当前远端项目新建会话，`Ctrl+O` 打开设备管理，`Ctrl+J` 切换远端终端。新会话的项目菜单只列出当前设备已登记的项目；选择其他项目会在该项目新建会话，不会移动原会话或草稿。切回本机后，快捷键恢复本机行为。

两种环境共用工作台、消息、输入、Plan 和审批界面。右栏沿用共享工具的显示顺序和布局偏好，提供摘要、变更、终端、文件预览、会话导航，另有 SSH 端口转发。摘要中的仓库信息来自远端 Git，不会读取本机任务、MCP 或技能。远端模型由主机配置，权限固定为 Ask，不会自动带入本机附件、插件或权限。

断开后保留当前窗口内的只读记录，离线不显示正在运行的状态。新宿主批量提供活动摘要，旧版手工宿主只列目录和会话。仅在当前窗口保存各设备的草稿，退出前请自行处理未发送的内容。

**断开**只关本机对应连接和转发；**停止宿主**是影响所有客户端的明确操作，存在任务、审批、活动终端或其他未完成请求时会拒绝；**移除主机**只删除本机记录，不卸载远端。自动重连受管宿主仅尝试重新附着，不会启动被停止的宿主。需要更新时先断开该设备，检查安装并确认切换到客户端附带的包。新包在远端校验和自检后才申请停机；宿主拒绝停机时保留原版本。候选启动失败时尝试恢复旧链接和进程。切换依据包摘要，并非自动判断新旧版本；不支持直接回切到已有的同名版本目录。异常退出留下的锁、socket 和暂存目录应由设备所有者核实，客户端不强行清除。

## 构建受管包

仅用可信、同一候选源码的原生 staging 输出。按下节准备每个平台的独立 runtime，再在原生 `Desktop/` 中用对应的 Node 24 运行：

```bash
node scripts/bundle-ssh-host.mjs /absolute/staged/runtime /absolute/new-bundles
node scripts/ssh-managed-fixture.mjs /absolute/new-bundles/linux-x64.tgz
```

macOS 使用 `darwin-arm64.tgz`。原生夹具用临时 HOME 验证校验失败、首次安装、目录登记、并发连接、显式停机和终端阻止更新，不使用真实凭据。它还会在隔离副本中移走 Step Code 入口，验证候选启动失败后能以只附着模式连回自动恢复的旧宿主，且新增项目仍在。成功切换用的是同一程序的两份不同摘要的包，不代表跨版本升级、断电恢复或硬崩溃恢复。

将两端生成的包放在同一构建输入目录，设置 `DFSC_SSH_BUNDLES` 指向该目录后运行 `pnpm build`。构建会把文件放进 `dist/ssh-hosts` 并将其摘要编入主进程。**构建输入是信任边界**，摘要不是独立的发布签名。未提供构建输入时只支持连接已有宿主。当前普通发行流程未自动汇集这两份原生包。

## 手工部署

宿主构建目标是 **Linux x64** 和 **macOS ARM64**。在目标平台原生构建，不能把 Linux 包复制到 Mac 上运行。需要 Git、原生 Node.js 24.x（建议使用仓库构建基线 24.16.0，含 npm）、Corepack 和 pnpm。Linux 还需要可编译 `node-pty` 的 C/C++ 工具链与 Python；macOS 使用对应 ARM64 预构建。远端账号必须是普通用户，SSH 登录和网络可达性由设备所有者或管理员另行授权。本流程不会启用或安装系统 SSH 服务，不改防火墙。

在**新的 DFSC 源码检出**的仓库根目录运行：

```bash
node scripts/ci-step-code.mjs
(cd Step-Code && corepack pnpm install --frozen-lockfile && corepack pnpm build:offline)
base="$HOME/.local/share/dfsc-ssh"
umask 077
install -d -m 700 "$base"
cd Desktop
ELECTRON_SKIP_BINARY_DOWNLOAD=1 corepack pnpm install --frozen-lockfile
corepack pnpm stage:ssh-host ../Step-Code "$base/runtime"
```

`stage:ssh-host` 要求全新的输出目录，校验仓库当前固定的 Step Code 提交和补丁，并测试打包后的 Node 能装载原生 PTY。迁移或升级时先另行 stage 到新目录，等任务结束后停掉旧宿主，再切换运行时。不要覆盖运行中的目录。

用远端实际路径创建 `$base/host.json`，权限设为 `0600`。`profile` 必须是短路径、私有、由该普通用户拥有的目录，与项目分开；不要将 HOME 或整个磁盘登记成项目。

```json
{
  "profile": "/home/dfsc/.local/share/dfsc-ssh/profile",
  "runtime": "/home/dfsc/.local/share/dfsc-ssh/runtime",
  "workspaces": ["/home/dfsc/projects/example"],
  "terminalHost": "/home/dfsc/.local/share/dfsc-ssh/runtime/terminal-runtime/host.cjs"
}
```

创建固定的登录入口 `$base/connect` 并设为 `0700`。SSH 远程执行入口由客户端固定，主机名、用户名和项目路径不会拼在远程 shell 命令里。

```sh
#!/bin/sh
set -eu
base="$HOME/.local/share/dfsc-ssh"
exec "$base/runtime/node/node" "$base/runtime/ssh-host.cjs" bridge --config "$base/host.json"
```

先在远端为这个 profile 独立配置模型。如果使用 Step 登录，在**远端可信终端**进入已登记项目目录，将 `profile` 设为 `host.json` 的实际路径后执行：

```bash
base="$HOME/.local/share/dfsc-ssh"
profile="$base/profile"   # 改成 host.json 指定的绝对路径
umask 077
install -d -m 700 "$profile" "$profile/step" "$profile/step/agent" "$profile/step/sessions"
STEPCODE_STORAGE_ROOT_DIR="$profile/step" \
STEP_CODING_AGENT_DIR="$profile/step/agent" \
STEP_CODING_AGENT_SESSION_DIR="$profile/step/sessions" \
STEPCODE_AUTH_PATH="$profile/step/auth.json" \
STEPCODE_LEGACY_AUTH_PATH="$profile/step/legacy-auth.json" \
STEPCODE_DISABLE_PI_SERVICES=1 \
"$base/runtime/node/node" "$base/runtime/step/dist/bundle/step.js"
```

在 Step Code 中执行 `/login`、`/model` 选择并保存模型，然后退出。远端凭据是 Step Code 原生的私有文件（`0600`），不是桌面凭据库；不要从已有 DFSC 安装或其他账号复制令牌，也不要把密钥写进 `host.json`。宿主不会继承调用者的模型 API Key、SSH agent 转发或 Windows 本地权限设置。运行时以 Ask 模式启动。项目登记限制了 DFSC 的文件、Git 和会话入口，**不是操作系统沙箱**：项目代码、交互终端和获批的命令拥有远端账号本来就有的权限。只接入可信项目，试运行建议使用专用普通账号和测试项目。

启动宿主：

```bash
"$base/runtime/node/node" "$base/runtime/ssh-host.cjs" serve --config "$base/host.json"
```

见到 `DFSC SSH host ready.` 后可连接。`serve` 适合现有的用户级进程管理器；没有进程管理器时可用 `start` 脱离当前终端，便于试跑，不能保证跨主机重启、睡眠或系统登出。客户端的 SSH bridge 不负责启动宿主，也不拥有远端任务。排查时优先用 `serve` 看标准错误。停机前在客户端确认任务和终端不再使用；然后在前台 `serve` 按 Ctrl+C，或通过启动它的进程管理器发送 SIGTERM。停宿主会结束活动任务和终端，与断开客户端不同。

## Windows 首连与重连

1. 在 DFSC 的 **SSH 工作区**中添加主机，填写地址、端口和远端用户名。使用系统 OpenSSH 客户端及公钥认证。可指定该主机专用的私钥路径（只保存引用），或留空使用已配置好的 SSH agent。不会读取 SSH 配置里的跳板和转发规则；不支持密码、交互解锁或为你修改系统服务。
2. 在远端可信终端或通过管理员取得实际用于该端口的 Ed25519 主机键指纹。例如标准 OpenSSH 主机可对其公钥运行 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256`。不要用同一次网络扫描显示的值当作独立证据。两者一致后保存。之后所有 SSH 通道均严格核对已固定的密钥。

   Windows 系统 `ssh-keyscan` 若报 `choose_kex: unsupported KEX method` 且未返回任何公钥，客户端会尝试 `%ProgramFiles%\Git\usr\bin\ssh-keyscan.exe`。此兼容路径只用于获取待核验的公钥；登录和转发仍使用系统 OpenSSH。未安装该工具时，可更新系统 OpenSSH 后重试。
3. 连接后选择远端项目和会话，或新建会话。最多同时连接八台主机，切回本机或切换设备不关闭其他连接。文件是小型 UTF-8 文本预览；宿主识别到疑似凭据或无法完成检查时，不返回该文件的预览。凭据识别是启发式的，不应把真实凭据放在登记的工作区内。Git diff 在远端读取，终端是远端交互 shell。不要把本地未提交改动当成会自动出现在远端的内容。
4. 若要访问远端 HTTP 开发页面，先让服务监听远端 `127.0.0.1`，再在 **端口转发**中输入其端口。Windows 端分配随机端口，只绑 `127.0.0.1`；远端 SSH 服务也必须允许这个 TCP 转发。转发属于当前主机连接，不随同主机内的项目切换而关闭。创建监听不保证远端 HTTP 服务已可用，同机其他进程可能访问该端口。断开、窗口重载或退出时关闭；重连不会自动恢复。只给需要预览的服务开端口。
5. SSH 断线、切回本机或退出桌面不会停止远端任务。网络中断后按 2、5、15 秒间隔有限重试，可取消。主动断开、认证失败、密钥不符和显式停机不持续重试。宿主仍存活时会附着同一 turn，待审批还有效才可手动处理。未确认的操作只读取服务器回执和会话状态，不会重发或自动批准。只有点击远端 **停止任务** 才请求停止。

## 故障与边界

| 现象 | 检查 |
| --- | --- |
| 连接失败、身份验证失败 | 检查实际主机/端口、Windows OpenSSH 客户端、远端用户名、该远端已授权的公钥或 SSH agent。无需把私钥复制到远端。 |
| 服务器公钥不同 | 立即停止。通过可信渠道确认是否真的换钥；确认后编辑该主机并重新核验。不同主机密钥不会继承旧会话导航。 |
| 找不到或无法启动宿主 | 检查固定 `connect` 入口、执行权限、绝对目录、CPU 架构、私有配置、可用 socket 路径；运行 `serve` 看诊断。登录 shell 启动脚本不要向非交互会话的 stdout 打印文本。 |
| 远端任务或模型失败 | 在远端确认 profile 对应的 Step Code 模型已配置、账号可用、项目路径还在。不要发送凭据或把真实 profile 拿来跑测试。 |
| 操作过期或主机已重启 | 先重新连并刷新。失效审批不能恢复或补发；宿主重启后只有 Step Code 已落盘的历史可恢复，不能续跑旧 turn。明确重新打开会话才能继续。 |
| 终端输入没有收到回执 | 客户端会丢弃尚未发出的按键，不会重放。先查看同一个远端终端的输出，确认命令是否已执行，再决定是否重新输入。 |
| 转发有本地端口但打不开 | 核对远端服务是否监听 `127.0.0.1` 的正确端口、配置是否允许 TCP 转发、连接是否仍活动。如果要开放公网，请另行选用受控部署流程。 |
| 停机后发现旧 socket | 先在远端确认原宿主确实已退出；硬崩溃留下的私有 socket 不会被客户端自动删。保留 profile 的会话/认证文件，交由该账号的管理员处理残留 socket。 |

本功能不包含跨主机迁移、凭据同步、自动批准、后台计划任务、直接公开端口和跨宿主故障续跑。Android/iOS URL 工作台是另一项能力。

## 隔离复验

在 Windows 的 `Desktop/` 检出目录，用锁定依赖运行协议和状态测试。这一层不连接任何主机，也不使用模型：

```powershell
pnpm typecheck
pnpm exec tsx --test 'tests/ssh-*.test.ts'
```

端到端测试使用 **Windows 系统 OpenSSH 客户端 → WSL Linux x64 内的临时 SSH 协议服务 → 原生 Step Code 与 PTY**。需要可从 Windows 回环访问的独立 WSL 测试环境及其中的普通用户。按部署章节的原生构建步骤，把 Linux 宿主 stage 到**新的测试目录**，不必创建真实账号的配置、`connect` 或凭据。另在 WSL 内一个空的测试前缀安装夹具依赖：

```bash
test_prefix="$(mktemp -d)"
npm install --prefix "$test_prefix" --save-exact --no-audit --no-fund ssh2@1.17.0
printf '%s\n' "$test_prefix/node_modules/ssh2"
```

在 Windows 的同一源码检出准备本机固定版本运行时，再从 `Desktop/` 执行。将示例中的两个 Linux 路径改为刚构建的宿主和刚安装的 `ssh2`：

```powershell
pnpm build
node scripts/verify-ssh-workspace.mjs Ubuntu-24.04 /absolute/test/runtime /absolute/test/node_modules/ssh2
```

夹具自行创建临时 Windows 用户数据、SSH 密钥、远端 HOME 和工作区；不访问现有 SSH 服务、不使用用户的 SSH agent 或模型凭据。它启动真实 SSH 协议和固定版本 Step Code，模型端点是仅回环的合成 SSE 服务。测试覆盖固定密钥与换钥拒绝、同一 turn 的断线及退出重连、待审批、Plan、停止、错误作用域拒绝、远端文件/Git/PTY 和仅回环转发。浏览器打开动作被截获来校验目标；转发的 HTTP 内容会真实读取。

设置与构建时一致的 `DFSC_SSH_BUNDLES` 后，Windows 夹具还会用独立入口测试经过真实 OpenSSH 的首次传包、登记第二个项目和停止宿主。双设备用两个独立 SSH 端口连接同一份远端项目和会话，以刻意制造相同 ID，验证草稿与转发隔离，不等同于两台不同物理设备。

要复验**未安装的 Windows 解包版**，先从已构建的同一检出运行 `node scripts/package-verification.mjs <新的绝对输出目录> --dir`。将 `DESKTOP_VERIFY_EXE` 临时指向该输出中的 `package/win-unpacked/Desktop for Step Code.exe`，重跑同一夹具。源码和解包版的报告分别在 `Desktop/test-results/ssh-workspace/` 和 `Desktop/test-results/ssh-workspace-packaged/` 中各次运行独立的 `run-*/result.json`。不要绕过夹具直接启动解包程序进行隔离复验，否则可能打开日用配置。两者均不代表正式安装器升级、实际模型账号、系统 OpenSSH 服务端或 macOS ARM64 验收。

## Windows → Mac mini 真机试跑

仅在用户同意的内网和专用普通账号上进行。Windows 使用隔离的 DFSC 测试档案，Mac 使用同一候选提交原生构建的 ARM64 宿主、独立 Step Code profile 和临时 Git 仓库。两台机器上现有的 DFSC、Codex 和日用项目保持不动。Mac 侧需要已授权的 SSH 入口（地址、端口、账号），以及从 Mac 本机可信终端取得的主机键指纹。入口未就绪就先停在预检；不为测试自动开启远程登录或修改防火墙。

| 检查 | 通过标准 |
| --- | --- |
| 原生宿主与登录 | Mac 的 `uname -m` 为 `arm64`，宿主 staging 的 PTY 自检通过。Windows 用专用密钥连到 Mac 的系统 SSH 服务，通过独立核对的指纹登记；若正式使用 SSH agent，再单独验证该认证方式。 |
| 工作位置与工具 | 在 Mac 测试仓库打开会话。Windows 能读远端文本与 Git diff，PTY 的 `pwd` 指向远端测试项目，Windows 的本地项目无变化。合成凭据文件不可预览，随后普通文件仍可打开。 |
| 同一任务续接 | 用 Mac 测试 profile 的模型启动一个有明确结果的任务。发出请求后断开 Windows 客户端，宿主保持运行；重新连接看到同一会话继续或已完成，没有重复提交。待审批的操作不自动执行，仍有效时可手动处理；显式停止只影响所选任务。 |
| 开发页面 | 用测试服务验证 Windows 随机回环端口能读取 Mac 回环的 HTTP 内容，断开后监听关闭，重连不自动重开。不开公网端口。 |
| 退出与复查 | 关闭测试连接，确认 Mac 的测试任务已结束，再正常停止测试宿主。记录两侧提交、系统及架构、认证方式和各项结果，不记录私钥、模型凭据或完整认证日志。不把真机试跑记作安装器或发布验收。 |
