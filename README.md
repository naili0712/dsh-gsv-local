# dsh-gsv-local

> **AI 辅助声明**：本插件由 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 辅助创建
> —— 代码、文档与内置音色素材均在与 DSH 的会话协作中产出，由仓库所有者审核后发布。
> 使用前请自行验证是否适合你的环境。

把**本机 GPT-SoVITS** 接入 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的语音插件。其定位为适配层，并非完整的 TTS 引擎。

工作流程如下：DSH 启动时，插件一并拉起引擎；每轮对话结束后，浏览器将待朗读的语句合成为语音并播放；DSH 关闭时，引擎随之退出，显存随之释放。

---

## 解决的问题

GPT-SoVITS 的 `api_v2.py` 仅提供 `/tts` 接口，使用其自有参数名；而 DSH 侧的 TTS 客户端仅支持 OpenAI 的 `/v1/audio/speech`。两套接口的参数格式互不兼容。

本插件承担三项职责：

1. **生命周期**：随 DSH 启停，引擎不常驻，不长期占用显存
2. **转译**：在 `9881` 端口提供 OpenAI 兼容端点，将请求转换为 GPT-SoVITS 的 `/tts` 格式
3. **发声**：浏览器侧监测一轮对话结束的时机，选取待朗读的语句进行合成与播放

```
DSH 启动 ──► 插件 ──► 拉起 api_v2.py (9880)
                └──► 监听 9881（OpenAI 兼容）
                                 ▲
一轮对话结束 ──► client.js ──────┘  选取一行、合成、播放
DSH 关闭 ──► 插件 ──► taskkill /T /F，引擎连同子进程一并退出
```

---

## 不承担的功能

- 并非可独立工作的语音合成器。缺少 GPT-SoVITS 运行时的情况下，它无法产生任何语音。
- 不打包任何模型权重。该部分体积达数十 GB，不宜纳入版本库。
- 不承担听写功能。听写请使用 DSH 自带的语音输入插件。

---

## 安装

### 从 GitHub（推荐）

```bash
git clone https://github.com/naili0712/dsh-gsv-local.git D:/app/dsh-gsv-local
dsh plugin --profile <你的 profile> add D:/app/dsh-gsv-local
```

注意事项：clone 得到的目录不可删除。`dsh plugin add <本地目录>` 安装的是链接（Windows 上为 junction），并非复制。源目录一旦删除，插件立即失效，且报错信息通常不足以定位原因。因此不应 clone 至临时目录。

### 从 profile 目录

```bash
dsh plugin add dsh-gsv-local
```

安装完成后需重启 DSH。

### 安装后自检

```bash
node <clone 目录>/scripts/setup.mjs
```

该脚本会逐项报告缺失项。正常情况下仅 `runtimeDir` 一项待补 —— 参考音色随包提供，无需另行准备。

---

## 配置（仅一项必填）

安装完成后，仅需填写 `runtimeDir` 即可正常发声。参考音频与台本均无需准备 —— 包内自带三段默认音色，首次启动时自动解压至 `~/.dsh/gsv-local/voices/`。

编辑 profile 的 `cordis.patch.yml`，按 `id: gsv-local` 覆盖：

```yaml
- id: gsv-local
  config:
    runtimeDir: 'D:/path/to/GPT-SoVITS'   # 唯一必填项：包含 api_v2.py 的目录
```

如需更换音色，追加一行（`ja` 为默认值，另有 `female` 与 `male`）：

```yaml
    voice: male
```

如需使用自备声音，则须同时提供以下两项，且必须成对：

```yaml
    refAudio: 'D:/path/to/voice.wav'      # 8–10 秒单人清晰录音
    promptText: '参考音频中逐字对应的内容'  # 须与录音完全一致，否则音色偏移
```

| 字段 | 说明 |
|---|---|
| `runtimeDir` | ★ 唯一必填项。GPT-SoVITS 运行时根目录，须包含 `api_v2.py` 与可用的 Python 解释器 |
| `pythonExe` | 解释器路径。留空则按平台自动寻找（Windows：`runtime/python.exe`；macOS/Linux：`runtime/python`、`.venv/bin/python` 等）。也可直接填**绝对路径**，例如自建 venv 的 `.../venv/bin/python` |
| `configRel` | 引擎加载的 TTS 配置，默认 `GPT_SoVITS/configs/tts_infer_v5turbo.yaml`；换成别的模型版本时改这里 |
| `voice` | 内置音色：`ja`（默认，日语）/ `female` / `male`（后两者为中文）。指定 `refAudio` 时此项被忽略 |
| `refAudio` | 留空则使用内置音色。自备时填 8–10 秒单人清晰录音 |
| `promptText` | 留空则使用内置台本。自备时填 `refAudio` 中逐字对应的文本，须一字不差 |
| `promptLang` | 参考音频的语言（`zh` / `ja` / `en`），默认 `ja` |
| `textLang` | 合成文本的语言，默认 `ja` |
| `enginePort` | 默认 `9880` |
| `proxyPort` | 默认 `9881` |

### 内置音色的来源

三段音色均非真人录音，完整来源与定性见 [`assets/default-voice/NOTICE.md`](assets/default-voice/NOTICE.md)。

- `ja`（默认，9.68 秒日语）：由本仓库使用 GPT-SoVITS 生成，音色参考自一段第三方素材。其性质为演绎产物，并非「无版权素材」—— 自身很可能不享有著作权，但音色来源的权利人仍然存在。
- `female` / `male`（约 6 秒，中文）：由 [MOSS-VoiceGenerator](https://huggingface.co/OpenMOSS-Team/MOSS-VoiceGenerator)（Apache-2.0）按文字描述合成，未参考任何人的录音，来源链条最短。

如需来源完全清晰的音色，请选用后两者，或自行录制。三段均仅作默认参考音色，不用于训练任何模型。

### 语言

`textLang` 决定合成文本按哪种语言处理（`zh` / `ja` / `en` / `yue` / `ko` / `auto` …），`promptLang` 决定参考音频是哪种语言。**两者要匹配同一种语言**，跨语言会产生音读，听起来既不像日语也不像中文。

- 内置音色 `ja` 对应 `promptLang: ja`，想用它就用 `textLang: ja`
- 内置音色 `female` / `male` 的参考音频是中文，配 `promptLang: zh`、`textLang: zh`

单条消息里还可以按行指定语言，见下文「朗读内容的选定」。

---

## 运行时的获取

GPT-SoVITS 本体请自行从上游获取：

- 项目主页：<https://github.com/RVC-Boss/GPT-SoVITS>
- 权重（`s1v3.ckpt`、`gsv-v5-pretrained/s2Gv5*.pth`）见上游 releases 与 HuggingFace

配置中的 `runtimeDir` 可指向任何一份能够运行 `api_v2.py` 的安装，不必与本插件位于同一目录。

仓库内附带 `scripts/setup.mjs`，用于检查配置所指向的运行时是否可正常启动：

```bash
node scripts/setup.mjs
```

该脚本仅执行检测与报告，不下载大型文件 —— 数十 GB 的运行时，其安装位置与版本应由使用者自行决定。

---

## 语音开关

输入框左侧工具行内、表情按钮右侧设有一个喇叭图标：

- 高亮表示语音开启；点击后变暗表示关闭。关闭状态下当轮不合成、不播放。
- 初次开启时，喇叭旁会出现「加载中」字样，表示引擎正在加载（约 20–30 秒）；字样消失后方可朗读第一句。
- 引擎起不来时（`runtimeDir` 没配、解释器不存在、进程崩溃、超时没有进展），字样会变成「启动失败」，鼠标悬停可看到具体原因；**再点一下是重试**，不是关闭。
- 开关状态保存于 `~/.dsh/gsv-local/prefs.json`，重启后保持。
- 关闭时会一并停止由本插件拉起的引擎，释放显存。若引擎由使用者自行启动，插件不会结束其进程，仅记录一条日志。
- 若开启状态下引擎已被关闭，插件会在下次切换开关时重新拉起。

---

## 朗读内容的选定

浏览器侧不朗读整篇回复，仅识别一行：

```
〔声〕これで、ちゃんと喋れるよ。
〔译〕这样就能好好说话了。
```

- `〔声〕` 行被送往合成，其余内容一律不朗读
- `〔译〕` 行供人阅读，不参与合成
- 缺少 `〔声〕` 行时，当轮不发声

该约定是有意为之：长达三分钟的路径、表格与数字，朗读出来只是噪音。

### 按行切换语言

在标记里可以指定这一行用哪种语言合成，覆盖 `textLang`：

```
〔声〕これで、ちゃんと喋れるよ。
〔声|zh〕这句话用中文念。
〔声|en〕This line is read in English.
```

取值与 GPT-SoVITS 的 `text_lang` 相同；写错或省略则回落到配置里的 `textLang`。
注意音色本身仍由参考音频决定 —— 用 `ja` 音色念中文会带日语口音，想得到自然的中文请用 `female` / `male` 音色（或用自备的中文参考音频）。

---

## 已知限制

- Windows 与 macOS 均已验证。macOS 上没有 `runtime/python.exe`，需要自建 venv 并把 `pythonExe` 指向它；退出时用进程组 SIGTERM 收掉 `api_v2` 的子进程（Windows 上仍是 `taskkill /T /F`）。Linux 未单独验证，机制与 macOS 相同。
- 参考音频解码走 `ffmpeg` CLI。Windows 整合包自带；macOS 需要自备（例如把 `imageio-ffmpeg` 的二进制放进 venv 的 `bin`，插件会把解释器所在目录加入引擎的 `PATH`）。
- 引擎加载约需 20–30 秒。此期间 DSH 已可使用，仅第一句需等待。
- 若 DSH 为崩溃退出而非正常关闭，引擎进程可能残留。下次启动时插件会检测端口，若已在运行则直接复用，不会重复启动。
- 参考音频的质量直接决定音色相似度，且没有第二次机会。

---

## 许可

MIT。`client.js` 中挑选发声行的规则思路参考了社区同类插件的做法，实现为独立完成。
