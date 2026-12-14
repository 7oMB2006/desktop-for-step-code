# 桌面巡游员：插件前端本地示例

源码和本地市场位于 `examples/community/desktop-companion/`。这是普通的可安装样例，不是 DFSC 内置桌宠，也不代表已公开上架。

## 本地试用

需要包含 `frontends` 的 DFSC 开发构建。可移动透明浮窗目前只在 Windows 启用。没有额外运行依赖，也不需要先构建插件。

1. 在「插件 → 市场来源」添加**本 README 所在目录的绝对路径**，不是 `plugins` 子目录。
2. 从「发现」安装「桌面巡游员」。打开插件详情的作者前端入口。
3. 把「巡游工作台」分别打开到右栏和普通独窗，试试更改预演速度、暂停和点击。
4. 打开独立的「桌面巡游员」，观察系统窗口在桌面巡游。试试点击角色、暂停、贴边与关闭，再从宿主找回窗口。浮窗不抢键盘焦点；也可以从插件详情找回或关闭它。
5. 在系统开启减少动态效果后重新打开浮窗，确认它不会自动移动。检查透明区域是否让出点击、宿主退出后浮窗是否消失。

## 随包文件

- `plugins/desktop-companion/step.plugin.json`：原生插件身份；无 MCP、命令或技能。
- `plugins/desktop-companion/dfsc.plugin.json`：两个作者前端入口和对应呈现形态。
- `plugins/desktop-companion/assets/icon.png`：从巡游员原图导出的包级图标，供市场和右栏使用。
- `plugins/desktop-companion/frontend/`：仅包含相对路径加载的 HTML、CSS、JavaScript 和原创 SVG。只有浮窗调用 `dfscFrontend`，工作台不使用宿主桥。

`node --test examples/community/desktop-companion/tests/companion.test.mjs` 检查移动几何和随包文件，不会打开桌面窗口。
