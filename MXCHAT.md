# Min

1. Windows 双击安装程序，可在向导里选择安装目录。使用便携包时，先解压整个 ZIP，再运行里面的 `Min.exe`；便携版使用同目录的 `User Data`，不与安装版争用窗口或配置。如果解压目录不可写，便携版会改用独立的用户配置目录。Mac 打开对应芯片的 DMG，将 `Min` 拖进「应用程序」。预发行 Mac 包使用即席签名，尚未经过 Apple 公证。
2. 在地址栏打开聊天网站。首次点击「识别图片文字」或「语音转文字」时，Min 会在当前窗口显示站点地址与「允许此站点／暂不授权」。OCR 同意后继续识别当前图片，不会授权麦克风；语音输入同意后按当前操作开始听写，如果原来的长按已被弹窗打断，重新按住即可。请求权限无需先安装模型，不会授权摄像头，也不会刷新页面。Windows 和 macOS 的系统麦克风隐私设置仍然有效。可在 Min 设置的「本机工具网站」撤销。旧版网页也可从 Min 菜单手动启用。
3. 从菜单选择「弹出页面」，当前网页及其会话会移到独立窗口。关闭独立窗口会回到浏览器里的原标签，无需重新登录。在 Min 中打开聊天的图片、文件、Office 或媒体预览时，预览使用单独的窗口。

在 Min 菜单选择「查看当前网站的麦克风权限」可以确认当前是未授权、仅本标签页授权、已信任网站授权，还是系统已禁止访问。首次请求会在当前窗口前显示「允许本标签页」和「不允许」；主浏览器地址栏旁会有「处理麦克风请求」入口。无需去侧栏寻找。

Min 默认使用简体中文，顶部显示「无痕浏览」。标签页在左侧竖排，可用地址栏左侧按钮收起或展开。把鼠标停在标签上可预览网页。普通标签使用独立的内存会话。同源表单提交、下载或导出入口，以及 Tally 站内跳转打开的子页面，沿用发起页面的临时会话。直接下载完成或取消后，空白子标签自动关闭。最后一个关联页面关闭时，清理该会话的站点数据和本机工具缓存。如果浏览器主窗口已关闭，关闭最后的独立窗口也会结束该会话。异常退出后，旧工具会话目录在下次启动时清理。手动保存的下载、书签和已安装的模型会保留。

支持的网页可以调用本机 OCR、截图、图片标注、离线语音输入、语音消息转写和听写稿。Windows 可滚动完成长截图，Mac 支持延时逐屏追加，首次截屏需要 macOS 屏幕录制权限。选择「检测模型」只查看本机状态，不提供在线下载。Min 优先读取电脑上已有的 Zipformer 和 SenseVoice，也可使用随包附带的模型；尚未安装模型的用户可选带模型的版本。关闭会话不会删除模型。

内置模型的版本会在本机未找到兼容模型时直接使用安装包内的 Zipformer 和 SenseVoice，用户安装浏览器后无需再下载语音模型。模型放在安装目录的 `resources/mxchat-models`（macOS 为 `.app/Contents/Resources/mxchat-models`）。麦克风仍使用系统授权。

附带 OCR 的版本使用本机 PP-OCRv5。Windows x64、Apple 芯片 Mac 和 Intel Mac 都在后台预热轻量检测和识别模型。Windows x64 与 Apple 芯片 Mac 在轻量模型未读到文字时会自动尝试高精度识别，也可以在图片预览中点「重新识别」直接调用。Windows 的高精度档使用高精度检测和识别，Apple 芯片 Mac 的高精度档复用轻量检测权重。Intel Mac 使用一套轻量模型。Windows 在 PP-OCRv5 无法完成识别时会尝试系统 OCR。

浏览器使用 Min 的标题栏和窗口按钮。支持的站点可在弹出的页面、媒体预览或设置里使用各自的标题栏。本机接口只在已配置的聊天站点的主页面启用。

Windows 和 macOS 上，独立聊天窗口不显示地址栏、标签栏或系统标题栏。支持系统磨砂材质时，激活的聊天窗口标题区、工具栏和外沿会显示磨砂效果，失焦时恢复为不透明灰色；聊天内容保持不透明。系统关闭透明效果时使用实色。

聊天图片和聊天记录独立打开，不以 OCR 或麦克风授权为前提。图片预览点「识别图片文字」时才向 Min 请求本站 OCR 权限；OCR 面板打开后，原图按实际剩余空间适配。

图片、视频和文本预览的置顶及窗口按钮与原工具在同一行。普通消息或引用打开的预览，若网页提供独立窗口操作，Min 会使用同一独立预览；若网页未提供该操作，仍保留可用的单行预览工具栏。没有自带工具栏的文件、PDF 和 Office 预览使用单行窗口控制。附件仍由原网页加载和处理。

圣经离线阅读和导航栏小工具使用一条紧凑的窗口标题栏，不显示内层重复标题。在支持且开启透明效果的 Windows 11 上，激活时标题栏使用系统磨砂，失焦时恢复浅灰实色。

Office 沿用 mxchat 独立文档窗口。mxchat-web 指定编辑器地址，Min 不预置地址；点击文档直接打开在线编辑，附件由外部编辑器处理，不向编辑器发送 Matrix 登录凭据。不同编辑器使用独立的临时会话。需要在本机 Office 中处理的附件，可以先下载。仅有一个编辑器初始化脚本在专用 Office 会话里有过滤例外。

导航栏在 Windows 可经确认导入同一账号的本机桌面收藏，既不修改桌面缓存，也不覆盖同网址的现有项。Windows 和 macOS 都支持加密账号同步、JSON 网址清单导入和导出；macOS 不读取其他应用的钥匙串。

## 更新、翻译与隐私

- 当前没有定制版自动升级渠道。Windows 安装版请从可信的发布页面下载新版安装程序并覆盖安装；便携版请先备份自己的书签，再解压干净的新版，勿把含有 `User Data` 的目录打包分享。macOS 请从可信来源替换应用。设置中的「检查 Min 上游版本」不是定制版升级。
- 网页右键菜单有「翻译网页」，翻译由本机 Bergamot 执行，首次使用需向上游下载模型。本版没有简体中文目标模型。
- 上游更新检查和使用统计默认关闭；只有显式启用才会联网。无痕隔离的是本站会话，不会隐藏访问流量、下载文件、书签或客户端内置的公开服务地址。敏感文档可先下载，不交给在线 Office。不要把后台凭证或私有服务直连配置放进客户端。

## 构建

```powershell
npm ci
npm run build
node scripts/packageMxchatWindows.js
node scripts/packageMxchatSetup.js --basic
```

打包目录是 `dist/app/min-win-x64`。源代码基于 Min 1.35.8，Min 的 Apache 2.0 许可证随发布包提供。

构建后运行 `npm run test:form-downloads`，可用本机模拟表单检查提交、重定向下载、取消下载及普通标签隔离，无需登录 Tally。

运行 `npm run test:mxchat-windowing` 可用隔离配置和本机测试页面检查独立预览、窗口关闭后回到原标签，以及侧栏关闭按钮。Windows 和 macOS 的发布流程都会执行这组测试。

### 构建包含语音模型和 OCR 的版本

在目标平台、架构匹配的环境中运行 `npm ci` 和 `npm run build`。运行 `node scripts/prepareMxchatReleaseModels.cjs <输出目录>` 获取带固定校验值和许可说明的中英 Zipformer 及 SenseVoiceSmall，再将 `MXCHAT_MODEL_PACKS` 设为该目录的绝对路径。不同平台可以指定各自的兼容模型目录。打包时会试加载两套模型。

在本机 Python 3.13 环境按 `.github/workflows/build-packages.yml` 安装固定版本的 OCR 构建依赖，执行 `python scripts/buildMxchatOcr.py dist/mxchat-ocr`。这一步只在构建机运行。将 `MXCHAT_OCR_BUNDLE` 设为生成目录的绝对路径。

- Windows x64 执行 `node scripts/packageMxchatWindows.js --with-models --with-ocr`，产物在 `dist/app/min-win-x64-offline-ocr`。`--with-models` 只要求语音模型；`--with-ocr` 会在 PP-OCRv5 资源缺失时停止打包。再执行 `node scripts/packageMxchatSetup.js` 可生成单文件安装程序。
- Apple 芯片在 arm64 macOS 执行 `npm run buildMacArm`。Intel Mac 在 x64 macOS 执行 `npm run buildMacIntel`。通过 `MXCHAT_MAC_SIGN_IDENTITY` 提供签名证书名称。对外分发 macOS 版本还需要完成公证。

## 第三方组件

- Zipformer 的模型许可和来源，以及 FunAudioLLM / Alibaba Group 的 SenseVoiceSmall 模型许可和来源，随 `mxchat-models` 提供。
- OCR 使用 Apache 2.0 的 [RapidOCR](https://github.com/RapidAI/RapidOCR/tree/v3.4.3) 和 [PP-OCRv5](https://github.com/PaddlePaddle/PaddleOCR)。ONNX 权重来自 [RapidOCR 模型库](https://www.modelscope.cn/models/RapidAI/RapidOCR/files)。
- 文件转写用的 FFmpeg 二进制、构建配置、上游软件许可及源代码索引来自 [ffmpeg-static b6.0](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.0)。FFmpeg 6.0 的[对应版本源码](https://ffmpeg.org/releases/ffmpeg-6.0.tar.xz)和各平台编译说明可从上游下载。包内的 `ffmpeg.LICENSE`、`ffmpeg.README` 及 Windows 同名 `.exe` 附属文件提供具体平台的源代码信息。
