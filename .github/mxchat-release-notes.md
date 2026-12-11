## 本版改动

- 修复点击系统消息通知时报错的问题。点击会切换到对应的聊天标签页或独立聊天窗口，并打开收到消息的会话。
- Windows 和 Apple 芯片 Mac 默认用轻量 PP-OCRv5 并在后台预热。轻量版未识别到文字时自动尝试高精度模型，也可在图片预览中点「重新识别」。Intel Mac 使用轻量 PP-OCRv5。Windows 系统 OCR 作为备用。
- 随包提供 Zipformer 实时听写和 SenseVoice 语音转写。模型均在本机运行。
- 配合新版 mxchat-web，Min 支持新消息通知、免打扰、隐藏通知详情和点击跳到聊天。
- Office 编辑的「保存」会暂存当前窗口的内容。关闭文档窗口时提交到聊天，提交成功后清理对应的旧版暂存副本。直接退出浏览器会丢弃尚未提交的新修改。手动下载的文件会保留。

## 下载

- Windows x64：`min-windows-x64-setup.exe` 或 `min-windows-x64-portable.zip`。便携包请整包解压后运行 `Min.exe`。
- Apple 芯片 Mac：`min-1.35.8-mac-arm64.dmg`。
- Intel Mac：`min-1.35.8-mac-x64.dmg`。

Windows 安装器未做发行者签名，macOS 安装包为即席签名，尚未经公证。`SHA256SUMS.txt` 提供下载校验值。
