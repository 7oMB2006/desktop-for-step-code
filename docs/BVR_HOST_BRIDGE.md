# BVR 宿主桥已退役

DFSC 不再启动 BVR 专用本地服务、发布 `bvr/host.json`、提供专用配置页面，
也不再根据 `bvr/config.json` 决定会话运行方式。依赖旧桥的“跟随 DFSC”
模式不再可用。已安装的通用插件仍按自身声明管理。

视频研究由 Catalyst 承接。安装 Catalyst 后，在插件配置中选择宿主模型，
确认视频、文本和语音识别的来源并保存。使用国内 Step Plan 时，宿主预设
优先选择共享的 `stepaudio-3-asr`；现有绑定保留原选择。字幕可用时，
语言研究优先使用字幕；缺少可用字幕时才需要音轨识别。视频理解另走
`model.video`。聊天语音输入仍默认使用 `stepaudio-3-asr-max`。

退役不卸载已有插件，不读取或迁移旧连接、密钥、Cookie 和授权，也不删除
研究结果。Catalyst 需要独立配置与授权。详见 [插件宿主](PLUGIN_HOST_BROKER.md)。
