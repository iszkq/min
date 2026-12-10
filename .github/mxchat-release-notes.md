## 下载安装

- Windows x64 可下载 `min-windows-x64-setup.exe`，或解压 `min-windows-x64-portable.zip` 后运行 `Min.exe`。
- Apple 芯片 Mac 可下载 `min-1.35.8-mac-arm64.dmg`。
- Intel Mac 可下载 `min-1.35.8-mac-x64.dmg`。

在 Min 地址栏打开聊天网站，首次从菜单选择「为此网站启用本机工具」。标签刷新后，即可直接在普通标签页使用。可在设置的「本机工具网站」中更改或清除已启用的网址。Min 优先使用电脑中已有的兼容语音模型。首次使用麦克风或 macOS 截屏时需要系统权限。

- 菜单里的「弹出页面」直接移动当前标签页，保留页面和会话。聊天页使用自己的独立窗口界面。
- 鼠标悬停在侧栏标签上，可查看网页标题、域名和页面缩略图。图标模式下可直接关闭当前悬停的标签。
- 编辑器听写使用中英 Zipformer，语音消息和音频文件使用 SenseVoiceSmall 在本机转写。
- 图片识别使用 PP-OCRv5。Windows 用高精度检测和识别，Apple 芯片用轻量检测与高精度识别，Intel Mac 用轻量模型。
- 默认跟随系统代理。地址栏可以选择搜索引擎，顶部显示无痕状态，左侧标签栏可拖动调整宽度或收成图标。
- Windows 顶部空白区使用原生窗口拖动。标签组增加「返回浏览」，窗口按钮在标签组里也可使用。支持的站点可以独立打开页面、媒体和 Office 文档。
- Windows 长截图支持自动滚动拼接。macOS 长截图通过延时逐屏追加。
- Mac 预发行包为即席签名，尚未经 Apple 公证。Windows 安装器未做发行者签名。

FFmpeg 源码与各平台的构建说明见 [第三方组件](https://github.com/iszkq/min/blob/master/MXCHAT.md#第三方组件)。`SHA256SUMS.txt` 提供安装包的校验值。
