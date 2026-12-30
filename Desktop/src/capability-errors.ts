import type { StepHostUnavailable } from './step-host-catalog';

export const stepHostUnavailableLabels: Record<StepHostUnavailable, [string, string]> = {
  'plan-preview-retired': ['Step Plan 已下线 Step 5 Preview，请重新选择模型', 'Step 5 Preview has retired from Step Plan. Select another model.'],
  'channel-unconfirmed': ['当前渠道未确认支持此模型', 'This model is not confirmed for this channel'],
  'region-unconfirmed': ['当前地区未确认支持此模型', 'This model is not confirmed for this region'],
  'model-not-adapted': ['DFSC 尚未为此能力适配该模型', 'DFSC has not integrated this model for this capability'],
  'model-not-selected': ['未选择插件模型', 'No plugin model selected'],
  'model-not-shared': ['未向插件共享此模型', 'Model not shared with plugins'],
  'model-not-listed': ['当前账户目录未列出 step-5', 'step-5 is not listed for this account'],
  'account-catalog-denied': ['当前账户未获准读取模型目录', 'This account was not authorized to read the model catalog'],
  'account-catalog-missing': ['当前渠道未提供可核验的账户模型目录', 'No verifiable account model catalog on this route'],
  'account-catalog-failed': ['无法读取账户模型目录', 'Could not read the account model catalog'],
};

export function capabilityErrorText(error: unknown, zh: boolean) {
  const message = String(error instanceof Error ? error.message : error);
  const code = /capability:([a-z-]+)/u.exec(message)?.[1];
  const messages: Record<string, [string, string]> = {
    ...stepHostUnavailableLabels,
    'invalid-input': ['输入无效，请检查名称、来源和内容。', 'Invalid input. Check the name, source and content.'],
    'already-exists': ['同名资源已存在，未覆盖已有内容。', 'This resource already exists. Existing files were not replaced.'],
    'not-found': ['资源已变化或不存在，请刷新后重试。', 'The resource changed or no longer exists. Refresh and retry.'],
    'stale': ['插件内容已变化，请刷新目录后重新打开。', 'The plugin changed. Refresh the catalog and reopen it.'],
    'webui-panel-failed': ['无法打开插件面板，请确认当前会话后重试。', 'Could not open the plugin panel. Check the current conversation and try again.'],
    'webui-offline': ['WebUI 服务已退出，请重新打开。', 'The WebUI service exited. Open it again.'],
    'webui-port-in-use': ['端口已被占用，请在前端的服务设置中换一个端口。', 'This port is in use. Choose another port in the frontend service settings.'],
    'webui-start-failed': ['无法启动或验证 WebUI 服务。请核对端口和插件安装后重试。', 'Could not start or verify WebUI. Check the port and plugin installation before retrying.'],
    'webui-stop-failed': ['无法确认 WebUI 服务是否已退出，请检查状态再重试。', 'WebUI process exit could not be confirmed. Check its status and try again.'],
    'webui-in-use': ['请先在前端的服务设置中停止服务，再更新或卸载插件。', 'Stop the service in the frontend service settings before updating or removing the plugin.'],
    'webui-unverified': ['无法验证 WebUI 服务，请重启服务。', 'Could not verify the WebUI service. Restart it and try again.'],
    'webui-key-required': ['更改 StepAudio 的接口地址或连接模式时，请重新填写 API Key。', 'Enter an API key for the new StepAudio endpoint or connection mode.'],
    'frontend-context': ['当前会话已切换或不可用，请回到对话后重试。', 'The conversation changed or is unavailable. Return to the conversation and try again.'],
    'frontend-tab-limit': ['右栏标签页已满。请先关闭一个标签页。', 'The right panel has reached its tab limit. Close a tab first.'],
    'frontend-limit': ['插件前端已达上限。请关闭一个前端后重试。', 'The plugin frontend limit has been reached. Close a frontend and try again.'],
    'frontend-load': ['无法加载插件前端。请核对插件安装后重试。', 'Could not load the plugin frontend. Check the plugin installation and try again.'],
    'frontend-unsupported': ['当前系统或显示区域不支持此打开方式。', 'This placement is unavailable on the current system or display.'],
    'plugin-conflict': ['插件名称或运行时 ID 冲突，请检查市场来源和已安装副本。', 'Plugin name or runtime ID conflict. Check marketplace sources and installed copies.'],
    'plugin-state-preservation-required': ['此旧版插件可能在安装目录中保存状态，更新或卸载已暂停。请保留插件及其状态，等待安全迁移方案。',
      'This older plugin may store state in its installation directory. Update or removal is paused; preserve the plugin and its state until a safe migration is available.'],
    'invalid-configuration': ['配置或字段声明无效，未应用更改。', 'Invalid configuration or field declaration. No changes were applied.'],
    'invalid-release': ['插件发布包含开发残留、敏感文件或未声明的运行依赖。请作者检查发布目录；本次未安装或替换。', 'The plugin release contains development artifacts, sensitive files or undeclared runtime dependencies. Ask its author to review the release directory; nothing was installed or replaced.'],
    'invalid-hooks': ['插件的 Hooks 声明无效，或发布目录包含不受支持的文件。请让作者检查声明和随包的受管 WASM。',
      'The Hooks declaration is invalid, or the package includes unsupported files. Ask its author to check the declaration and any managed WASM modules.'],
    'unsupported-hooks': ['此插件使用当前版本不支持的 Hooks 协议。', 'This plugin uses a Hooks protocol this version cannot load.'],
    'stale-configuration': ['配置已被其他操作更新。当前草稿已保留，请重新载入后核对。', 'Configuration changed elsewhere. Your draft is retained; reload and review it.'],
    'update-configuration-mismatch': ['已保存的配置与当前安装记录不匹配。释放会话无法解决此问题，请保留现场以便排查。', 'Saved configuration does not match this installation. Releasing sessions will not help; preserve the files for diagnosis.'],
    'settings-committed-unverified': ['配置已保存，但插件内容或完整性复查失败。请勿重复提交；刷新目录后核对已保存的配置。', 'Settings were saved, but the plugin content or integrity recheck failed. Do not submit again; refresh the catalog and review the saved settings.'],
    'configuration-schema-changed': ['插件配置格式已变化，旧配置未自动转换。', 'The plugin configuration schema changed. Existing settings were not converted.'],
    'configuration-consumer-conflict': ['MCP 设置覆盖了插件服务，请先检查该服务的启动配置。', 'MCP settings override this plugin service. Review its launch configuration first.'],
    'host-unavailable': ['当前运行时或插件安装不支持宿主模型设置。请更新宿主并核对安装来源。', 'This runtime or installation does not support host model settings. Update the host and check the installation source.'],
    'host-approval-stale': ['当前授权对象已变化或未连接。请核对当前会话和额度设置后重试。', 'The authorization target changed or disconnected. Check the current conversation and quota settings, then retry.'],
    'host-approval-expired': ['授权确认已结束，未授予访问权限。', 'The authorization prompt ended without granting access.'],
    'invalid-host-declaration': ['插件的宿主能力声明无效或版本不受支持，未授予模型访问。', 'The host capability declaration is invalid or unsupported. Model access was not granted.'],
    'host-selection-incomplete': ['独立配置已保存，但模式提交结果未确认。旧启动已失效，请重新载入后核对并保存。', 'Independent settings were saved, but the mode commit could not be confirmed. Previous launches are invalid; reload, review and save again.'],
    'invalid-path': ['路径包含链接或超出允许范围，操作已阻止。', 'The path contains links or is outside the allowed location.'],
    'local-unbound': ['请先关联原来的本地市场文件夹。', 'Link the original local marketplace folder first.'],
    'local-invalid': ['本地插件或市场清单无效，请检查文件夹和插件 ID。', 'Invalid local package or marketplace. Check the folder and plugin IDs.'],
    'local-missing': ['本地来源不可用，请检查目录或重新关联。', 'Local source unavailable. Check or relink the folder.'],
    'read-only': ['此资源由插件或运行时管理，不能单独修改。', 'This resource is managed by its plugin or runtime.'],
    'too-large': ['来源文件过多或过大，未完成导入。', 'The source contains too many files or is too large.'],
    'marketplace-failed': ['市场操作失败，请检查来源、网络和 Git 环境。', 'Marketplace operation failed. Check the source, network and Git environment.'],
    'marketplace-network': ['市场连接中断或无法建立连接，请检查网络后重试。', 'The marketplace connection failed or was interrupted. Check the network and retry.'],
    'marketplace-dns': ['无法解析市场服务器地址，请检查网络或 DNS。', 'The marketplace server address could not be resolved. Check the network or DNS.'],
    'marketplace-proxy': ['连接市场的代理不可用或需要认证，请检查代理设置。', 'The marketplace proxy is unavailable or requires authentication. Check its settings.'],
    'marketplace-tls': ['市场连接的证书校验失败，请检查系统时间、证书或代理。', 'Marketplace certificate verification failed. Check the system clock, certificates or proxy.'],
    'marketplace-auth': ['Git 无法完成市场认证或访问被拒绝，请检查访问权限。', 'Git could not authenticate to the marketplace or access was denied. Check access permissions.'],
    'marketplace-source-unavailable': ['市场仓库不可访问，请检查来源地址及访问权限。', 'The marketplace repository is unavailable. Check its address and access permissions.'],
    'marketplace-branch-unavailable': ['无法确定市场登记的分支，或远端分支不存在。', 'The registered marketplace branch is unknown or missing on the remote.'],
    'marketplace-invalid-snapshot': ['市场索引校验未通过，未切换版本。', 'Marketplace validation failed. The active version was not changed.'],
    'marketplace-git-missing': ['插件管理进程找不到 Git，请检查 Git 安装及启动环境。', 'The plugin management process could not find Git. Check its installation and launch environment.'],
    'marketplace-permission': ['无法写入市场缓存，访问被系统拒绝。请检查目录权限。', 'The system denied access to the marketplace cache. Check directory permissions.'],
    'marketplace-locked': ['市场缓存存在 Git 锁或文件占用，请等待相关操作结束后重试，勿直接删除锁文件。', 'The marketplace cache is locked or in use. Wait for the owning operation; do not delete lock files blindly.'],
    'marketplace-conflict': ['市场缓存无法快进更新，存在本地更改或分支分歧。请保留现场以便排查。', 'The marketplace cache cannot fast-forward because of local changes or divergent history. Preserve it for diagnosis.'],
    'marketplace-timeout': ['市场刷新超时，未能确认完成。请检查连接后手动重试。', 'Marketplace refresh timed out and completion was not confirmed. Check the connection before retrying manually.'],
    'marketplace-cancelled': ['市场刷新已取消，未能确认完成。', 'Marketplace refresh was cancelled and completion was not confirmed.'],
    'marketplace-output-limit': ['Git 输出超出安全上限，市场刷新未完成。请保留诊断编号。', 'Git exceeded the safe output limit. Marketplace refresh did not complete; retain the diagnostic ID.'],
    'profile-isolation': ['无法确认 Desktop 独立配置，操作已阻止。', 'Desktop profile isolation could not be verified.'],
    'resource-in-use': ['插件仍被会话占用或无法确认已释放。请在插件页查看占用详情，处理后重新检查。', 'The plugin is still in use or its release could not be verified. Review the affected sessions in the plugin page, resolve their state and check again.'],
    'update-capabilities-changed': ['新版的服务结构或默认开关已变化，需要迁移确认；本次未替换旧版。', 'Service declarations or defaults changed and require migration review; the installed version was not replaced.'],
    'update-recovery-required': ['插件更新恢复未完成。请停止使用该插件并保留现场，不要重装覆盖；需要检查恢复记录。', 'Plugin update recovery needs attention. Stop using this plugin and preserve its files; do not overwrite it by reinstalling.'],
    'release-unconfirmed': ['无法确认相关进程已全部退出，未继续修改插件。请查看会话状态后重新检查。', 'Complete process exit could not be confirmed. The plugin mutation was stopped; review the sessions and check again.'],
    'runtime-history-unavailable': ['会话的持久历史暂不可用，无法安全重启。请保留会话并核对历史文件后再操作。', 'Saved session history is unavailable, so this session cannot be safely restarted. Preserve it and review the history files before proceeding.'],
    'restart-state-changed': ['会话或后台命令的状态已变化，本次没有重启。请重新选择「重启运行时」。', 'The conversation or its background commands changed. No restart was performed. Choose Restart runtime again.'],
    'restart-state-unknown': ['无法核实此会话的运行状态，本次没有重启。请等待连接恢复后重试。', 'The session’s runtime state could not be verified. No restart was performed. Wait for it to reconnect, then try again.'],
    'restart-session-unconfirmed': ['运行时已重新启动，但无法确认原会话已恢复。请从侧栏打开原会话核对。', 'The runtime started again, but the original conversation could not be verified. Open it from the sidebar to review.'],
    'runtime-changed': ['检查后会话运行实例已变化，未沿用旧的重启确认。请重新检查。', 'A runtime changed after the check. Previous restart consent was not reused. Check again.'],
    'runtime-ownership-unknown': ['无法核实插件占用，未修改插件。请等待运行时连接后重新检查。', 'Plugin ownership could not be verified. Nothing was changed. Wait for the runtime to connect, then check again.'],
    'runtime-state-unknown': ['无法核实会话是否空闲，未修改插件。请重新检查。', 'Session activity could not be verified. Nothing was changed. Check again.'],
    'runtime-cleanup-unconfirmed': ['尚无法确认旧进程已退出，未修改插件。请重新检查。', 'Previous process exit could not be confirmed. Nothing was changed. Check again.'],
    'runtime-plugin-starting': ['插件仍在启动，请等待后重新检查。', 'The plugin is still starting. Wait, then check again.'],
    'runtime-protected': ['有运行实例受 Remote 或外部任务保护，请重新检查详情。', 'A runtime is managed by Remote or an external task. Check again for details.'],
    'remote-maintenance-unavailable': ['暂无法暂停此会话的远程回传，未继续操作。请检查远程访问或稍后重试。', 'Remote forwarding could not be paused. Check Remote Access or try again; the operation did not proceed.'],
    'update-operation-interrupted': ['上次更新被中断，安装与会话恢复结果需要核对。请保留现场，不要重复更新。', 'The previous update was interrupted. Verify installation and session recovery before retrying; preserve the existing files.'],
    'update-operation-record-failed': ['更新进度记录未能保存，请核对安装结果和会话状态，勿重复提交。', 'Update progress could not be saved. Review the installation and sessions; do not repeat the update blindly.'],
    'removal-operation-interrupted': ['上次卸载被中断，插件与会话恢复结果需要核对。请保留现场，不要重复卸载。', 'The previous removal was interrupted. Review the plugin and session recovery; preserve the files and do not repeat removal.'],
    'removal-operation-record-failed': ['卸载进度记录未能保存，请核对插件和会话状态，勿重复卸载。', 'Removal progress could not be saved. Review the plugin and sessions; do not repeat removal.'],
    'removal-operation-record-invalid': ['卸载记录无法读取或格式无效。请保留现场并核对插件和会话状态，不要重复卸载。', 'The removal record is unreadable or invalid. Preserve the files and review the plugin and sessions; do not repeat removal.'],
    'removal-wait-expired': ['已等待 30 分钟，插件未卸载。可重新检查后再安排。', 'The 30-minute wait expired. Nothing was uninstalled. Check again to schedule a new attempt.'],
    'removal-already-waiting': ['已有一个插件等待卸载。请先查看或取消该操作。', 'Another plugin is already waiting to uninstall. View or cancel that operation first.'],
    'removal-no-longer-waiting': ['该操作已不在等待中，请查看当前进度。', 'This operation is no longer waiting. Check its current progress.'],
    'removal-review-required': ['上次卸载尚未核实，请先核对结果。', 'Review the previous uninstall outcome before scheduling another.'],
    'reload-unsupported': ['此插件没有可重载的 MCP 服务。', 'This plugin has no reloadable MCP services.'],
    'busy': ['共享设置、撤销或更新操作尚未结束，请完成后重试。', 'A shared settings, undo or update operation is still in progress. Finish it and retry.'],
    'workspace-busy': ['工作区正在切换，请等待切换完成后重试。', 'The workspace is changing. Wait for it to finish and retry.'],
    'session-busy': ['有会话仍在执行任务、整理上下文或变更状态，请结束后重试。', 'A session is running, compacting or changing state. Wait for it to finish and retry.'],
    'background-commands-running': ['有会话的后台命令仍在运行，未修改插件。', 'Background commands are still running. The plugin was not changed.'],
    'remote-attached': ['有会话仍绑定 Remote，请先解除绑定后重试。', 'A session is still attached to Remote. Unbind it and retry.'],
    'side-question-active': ['有会话的旁路提问尚未结束，请完成或取消后重试。', 'A session has an active side question. Finish or cancel it and retry.'],
    'background-active': ['有会话仍有后台代理在运行，请结束后台任务后重试。', 'A session still has active background agents. Finish their work and retry.'],
    'goal-active': ['有会话的 Goal 仍在运行，请先暂停该目标后重试。', 'A session has an active Goal. Pause it and retry.'],
    'messages-queued': ['有会话还有待发送消息，请发送或撤回后重试。', 'A session has pending messages. Send or withdraw them and retry.'],
    'runtime-unavailable': ['无法确认会话运行状态：运行时未连接或查询超时。请检查连接后重试。', 'The runtime is disconnected or its state query timed out. Check the connection and retry.'],
    'access-denied': ['无法修改插件文件或记录：访问被拒绝。请检查目录权限。', 'Access to plugin files or records was denied. Check directory permissions.'],
    'operation-denied': ['系统拒绝修改插件文件或记录，可能与权限或文件占用有关。', 'The system refused to modify plugin files or records. Check permissions and open file handles.'],
    'file-in-use': ['插件文件或目录正在被使用，请释放占用后重试。', 'A plugin file or directory is in use. Release it and retry.'],
    'directory-not-empty': ['目录删除未完成，仍有残留文件。请保留现场以便排查。', 'Directory removal did not finish and files remain. Preserve them for diagnosis.'],
    'storage': ['插件管理记录无法读取或格式无效，请保留现场以便排查。', 'Plugin management records are unreadable or invalid. Preserve them for diagnosis.'],
    'management-unavailable': ['无法确认管理进程已退出，已暂停后续插件操作。请保留现场，重启应用后核对安装状态。', 'The management process may still be running. Further plugin operations are blocked. Preserve the files and restart the app to reconcile its state.'],
    'management-committed': ['更改已提交，但无法确认管理进程已退出。请勿重复操作；重启应用后核对结果。', 'The change was committed, but management process exit could not be confirmed. Do not retry; restart the app and verify the result.'],
    'management-uncertain': ['管理进程异常，无法确认操作是否已提交。已暂停后续操作，请勿重复安装或卸载。', 'The management operation outcome is unknown. Further operations are blocked; do not repeat the installation or removal.'],
    'scheduled-work': ['仍有定时任务可能使用插件资源，请先停用相关 Cron 任务后再修改。', 'Scheduled work may use these plugin resources. Disable its Cron jobs before making changes.'],
  };
  const text = messages[code ?? '']?.[zh ? 0 : 1]
    ?? (zh ? '操作未完成，请检查资源及运行状态后重试。' : 'The operation did not complete. Check the resource and session state, then retry.');
  const diagnosticId = /\bdiagnostic:([a-f0-9]{12})\b/u.exec(message)?.[1];
  return diagnosticId ? `${text} ${zh ? '诊断编号：' : 'Diagnostic ID: '}${diagnosticId}` : text;
}

export function pluginUpdateErrorText(error: unknown, zh: boolean) {
  if (!/capability:stale-configuration(?![a-z-])/u.test(String(error))) return capabilityErrorText(error, zh);
  return zh
    ? '插件配置在更新检查后发生了变化，请重新检查。'
    : 'Plugin configuration changed after the update check. Check again.';
}

export function capabilityWarningText(value: string, zh: boolean) {
  if (value === 'capability:plugin-selection-unavailable') return zh
    ? '插件已更新，但未能恢复模型选择。请在插件设置中重新选择调用来源。'
    : 'The plugin was updated, but model selections could not be restored. Select sources again in plugin settings.';
  if (value === 'capability:plugin-permissions-unavailable') return zh
    ? '插件已更新，但无法保存授权。请重启后检查插件权限。'
    : 'The plugin was updated, but permissions could not be saved. Restart and check plugin permissions.';
  if (value === 'capability:plugin-storage-incomplete') return zh
    ? '插件已卸载，但插件存储未完全清除。无需重复卸载。' : 'Plugin uninstalled, but some plugin storage may remain. Do not repeat removal.';
  return /^capability:[a-z-]+(?:; diagnostic:[a-f0-9]{12})?$/u.test(value)
    ? capabilityErrorText(value, zh) : value;
}
