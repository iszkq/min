## 下载安装

- Windows x64：下载 `mxchat-min-windows-x64-setup.exe`。也可下载便携 ZIP，完整解压后运行 `mxchat Min.exe`。
- Apple 芯片 Mac：下载 `mxchat-min-1.35.8-mac-arm64.dmg`。
- Intel Mac：下载 `mxchat-min-1.35.8-mac-x64.dmg`。

打开 Min 菜单中的「打开 mxchat 专用标签」，输入自己的 mxchat 网址，即可使用内置离线工具。程序优先使用电脑中已有的兼容语音模型。首次使用麦克风或 macOS 截屏时需要系统权限。

- 编辑器听写使用中英 Zipformer，语音消息和音频文件使用 SenseVoiceSmall 在本机转写。
- 图片识别使用 PP-OCRv5。Windows 用高精度检测和识别，Apple 芯片用轻量检测与高精度识别，Intel Mac 用轻量模型。
- 标签页默认无痕。左侧标签栏可折叠，顶部留有更宽的拖动区。mxchat 主窗口、媒体和 Office 文档可以独立打开。
- Windows 长截图支持自动滚动拼接。macOS 长截图通过延时逐屏追加。
- Mac 预发行包为即席签名，尚未经 Apple 公证。Windows 安装器未做发行者签名。

FFmpeg 源码与各平台的构建说明见 [第三方组件](https://github.com/iszkq/min/blob/master/MXCHAT.md#第三方组件)。`SHA256SUMS.txt` 提供安装包的校验值。
