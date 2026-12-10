# Min

1. Windows 双击安装程序，或解压整个便携包后运行 `Min.exe`。Mac 打开对应芯片的 DMG，将 `Min` 拖进「应用程序」。预发行 Mac 包使用即席签名，尚未经过 Apple 公证。
2. 在地址栏打开聊天网站。首次使用时，在 Min 菜单选择「为此网站启用本机工具」，标签刷新后即可直接使用。可在 Min 设置的「本机工具网站」里查看或更改已启用的网址。
3. 从菜单选择「弹出页面」，当前网页及其会话会移到独立窗口。关闭独立窗口会结束该会话。

Min 默认使用简体中文，顶部显示「无痕浏览」。标签页在左侧竖排，可用地址栏左侧按钮收起或展开。把鼠标停在标签上可预览网页。各标签使用独立的内存会话，关闭标签或弹出的页面时清理该会话的站点数据和本机工具缓存。异常退出后，旧工具会话目录在下次启动时清理。手动保存的下载、书签和已安装的模型会保留。

支持的网页可以调用本机 OCR、截图、图片标注、离线语音输入、语音消息转写和听写稿。Windows 可滚动完成长截图，Mac 支持延时逐屏追加，首次截屏需要 macOS 屏幕录制权限。选择「检测模型」可以查看状态。程序优先检测电脑上已装好的 Zipformer 和 SenseVoice，也会检查旧本地助手的模型目录。关闭会话不会删除模型。

内置模型的版本会在本机未找到兼容模型时直接使用安装包内的 Zipformer 和 SenseVoice，用户安装浏览器后无需再下载语音模型。模型放在安装目录的 `resources/mxchat-models`（macOS 为 `.app/Contents/Resources/mxchat-models`）。麦克风仍使用系统授权。

附带 OCR 的版本使用本机 PP-OCRv5。Windows x64 使用高精度检测和识别，Apple 芯片使用轻量检测和高精度识别，Intel Mac 使用轻量检测和识别。Windows 在 PP-OCRv5 失败或识别不到文字时会尝试系统 OCR。

浏览器使用 Min 的标题栏和窗口按钮。支持的站点可在弹出的页面、媒体预览或设置里使用各自的标题栏。本机接口只在已配置的聊天站点的主页面启用。

## 构建

```powershell
npm ci
npm run build
node scripts/packageMxchatWindows.js
```

打包目录是 `dist/app/min-win-x64`。源代码基于 Min 1.35.8，Min 的 Apache 2.0 许可证随发布包提供。

### 构建包含语音模型和 OCR 的版本

在目标平台、架构匹配的环境中运行 `npm ci` 和 `npm run build`。运行 `node scripts/prepareMxchatReleaseModels.cjs <输出目录>` 获取带固定校验值和许可说明的中英 Zipformer 及 SenseVoiceSmall，再将 `MXCHAT_MODEL_PACKS` 设为该目录的绝对路径。不同平台可以指定各自的兼容模型目录。打包时会试加载两套模型。

在本机 Python 3.13 环境按 `.github/workflows/build-packages.yml` 安装固定版本的 OCR 构建依赖，执行 `python scripts/buildMxchatOcr.py dist/mxchat-ocr`。这一步只在构建机运行。将 `MXCHAT_OCR_BUNDLE` 设为生成目录的绝对路径。

- Windows x64 执行 `node scripts/packageMxchatWindows.js --with-models`，产物在 `dist/app/min-win-x64-offline-ocr`。再执行 `node scripts/packageMxchatSetup.js` 可生成单文件安装程序。
- Apple 芯片在 arm64 macOS 执行 `npm run buildMacArm`。Intel Mac 在 x64 macOS 执行 `npm run buildMacIntel`。通过 `MXCHAT_MAC_SIGN_IDENTITY` 提供签名证书名称。对外分发 macOS 版本还需要完成公证。

## 第三方组件

- Zipformer 的模型许可和来源，以及 FunAudioLLM / Alibaba Group 的 SenseVoiceSmall 模型许可和来源，随 `mxchat-models` 提供。
- OCR 使用 Apache 2.0 的 [RapidOCR](https://github.com/RapidAI/RapidOCR/tree/v3.4.3) 和 [PP-OCRv5](https://github.com/PaddlePaddle/PaddleOCR)。ONNX 权重来自 [RapidOCR 模型库](https://www.modelscope.cn/models/RapidAI/RapidOCR/files)。
- 文件转写用的 FFmpeg 二进制、构建配置、上游软件许可及源代码索引来自 [ffmpeg-static b6.0](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.0)。FFmpeg 6.0 的[对应版本源码](https://ffmpeg.org/releases/ffmpeg-6.0.tar.xz)和各平台编译说明可从上游下载。包内的 `ffmpeg.LICENSE`、`ffmpeg.README` 及 Windows 同名 `.exe` 附属文件提供具体平台的源代码信息。
