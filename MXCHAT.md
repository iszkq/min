# mxchat Min

1. Windows 双击安装程序，或解压整个便携包后运行 `mxchat Min.exe`。Mac 打开对应芯片的 DMG，将 `mxchat Min` 拖进「应用程序」。预发行 Mac 包使用即席签名，尚未经过 Apple 公证。
2. 从 Min 菜单选择「打开 mxchat 专用标签」，输入你信任的 mxchat 网页地址。首次在这个无痕会话中需要登录 Matrix。
3. 登录后选择「弹出当前 mxchat 页面」。正在运行的会话会移到独立窗口，保留当前聊天和状态。关闭独立窗口会结束该会话。

Min 默认使用简体中文，所有网页标签均使用无痕浏览。标签页在左侧竖排，可用地址栏左侧按钮收起或展开。普通网站使用隔离的内存会话，浏览器重启后从空白标签开始。mxchat 专用标签使用独立的磁盘分区，退出时清理该会话的登录、站点数据、设备缓存和本机工具缓存。异常退出后，旧会话目录在下次启动时清理。手动保存的下载、书签和已安装的模型会保留。

本机 OCR、截图、图片标注、离线语音输入、语音消息转写和听写稿通过专用标签使用。Windows 可滚动完成长截图，Mac 支持延时逐屏追加，首次截屏需要 macOS 屏幕录制权限。选择「检测 mxchat 离线模型」可以查看状态。程序优先检测电脑上已装好的 Zipformer 和 SenseVoice，也会检查旧本地助手的模型目录。关闭会话不会删除模型。

内置模型的版本会在本机未找到兼容模型时直接使用安装包内的 Zipformer 和 SenseVoice，用户安装浏览器后无需再下载语音模型。模型放在安装目录的 `resources/mxchat-models`（macOS 为 `.app/Contents/Resources/mxchat-models`）。麦克风仍使用系统授权。

附带 OCR 的版本使用本机 PP-OCRv5。Windows x64 使用高精度检测和识别，Apple 芯片使用轻量检测和高精度识别，Intel Mac 使用轻量检测和识别。Windows 在 PP-OCRv5 失败或识别不到文字时会尝试系统 OCR。

主窗口沿用 mxchat Windows 客户端的自定义标题栏和窗口按钮，受支持的 Windows 11 版本使用亚克力背景。媒体预览、小勤 AI 和设置在独立窗口中使用各自的标题栏。普通网页没有 mxchat 的本机接口。Office 编辑、桌面托盘、跨应用全局快捷键等仍以 Windows 客户端为准。

## 构建

```powershell
npm ci
npm run build
node scripts/packageMxchatWindows.js
```

打包目录是 `dist/app/mxchat-min-win-x64`。源代码基于 Min 1.35.8，Min 的 Apache 2.0 许可证随发布包提供。

### 构建包含语音模型和 OCR 的版本

在目标平台、架构匹配的环境中运行 `npm ci` 和 `npm run build`。运行 `node scripts/prepareMxchatReleaseModels.cjs <输出目录>` 获取带固定校验值和许可说明的中英 Zipformer 及 SenseVoiceSmall，再将 `MXCHAT_MODEL_PACKS` 设为该目录的绝对路径。不同平台可以指定各自的兼容模型目录。打包时会试加载两套模型。

在本机 Python 3.13 环境安装 `rapidocr==3.4.3`、`onnxruntime==1.22.0`、`pyinstaller==6.13.0`，执行 `python scripts/buildMxchatOcr.py dist/mxchat-ocr`。这一步只在构建机运行。将 `MXCHAT_OCR_BUNDLE` 设为生成目录的绝对路径。

- Windows x64 执行 `node scripts/packageMxchatWindows.js --with-models`，产物在 `dist/app/mxchat-min-win-x64-offline-ocr`。再执行 `node scripts/packageMxchatSetup.js` 可生成单文件安装程序。
- Apple 芯片在 arm64 macOS 执行 `npm run buildMacArm`。Intel Mac 在 x64 macOS 执行 `npm run buildMacIntel`。通过 `MXCHAT_MAC_SIGN_IDENTITY` 提供签名证书名称。对外分发 macOS 版本还需要完成公证。

## 第三方组件

- Zipformer 的模型许可和来源，以及 FunAudioLLM / Alibaba Group 的 SenseVoiceSmall 模型许可和来源，随 `mxchat-models` 提供。
- OCR 使用 Apache 2.0 的 [RapidOCR](https://github.com/RapidAI/RapidOCR/tree/v3.4.3) 和 [PP-OCRv5](https://github.com/PaddlePaddle/PaddleOCR)。ONNX 权重来自 [RapidOCR 模型库](https://www.modelscope.cn/models/RapidAI/RapidOCR/files)。
- 文件转写用的 FFmpeg 二进制、构建配置、上游软件许可及源代码索引来自 [ffmpeg-static b6.0](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.0)。FFmpeg 6.0 的[对应版本源码](https://ffmpeg.org/releases/ffmpeg-6.0.tar.xz)和各平台编译说明可从上游下载。包内的 `ffmpeg.LICENSE`、`ffmpeg.README` 及 Windows 同名 `.exe` 附属文件提供具体平台的源代码信息。
