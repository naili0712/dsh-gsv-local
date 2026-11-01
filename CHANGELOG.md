# 变更记录

格式跟 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 走，版本号跟语义化版本。

## [Unreleased]

### 说明
- 本仓库曾于 2026-10-29 一度停用，2026-11-02 恢复上传。提交历史与文件完整，期间本地副本一直可用，功能未中断。
  因此在 GitHub 上看到的仓库创建时间会晚于实际首次发布时间，Stars 与 issue 记录也已归零，均源于此。
- 插件市场条目 `data/plugins/naili0712__dsh-gsv-local.yml` 的链接地址未变，现已重新可达。

## [0.4.0] - 2026-10-28

### 新增
- **语音开关**：输入框左侧工具行（表情按钮右边）多了一个喇叭按钮，点一下开 / 关。
  开关状态存在 `~/.dsh/gsv-local/prefs.json`，重启后保持。
- 新增两个同源路由：`GET /dsh-gsv-local/state`（读当前状态）、`POST /dsh-gsv-local/enabled`（切换）。
- 打开时按钮旁边显示「加载中」，引擎就绪后自动消失（每 2 秒轮询一次，上限 3 分钟）。

### 变更
- 关掉语音会把这个插件拉起的引擎一并停掉（`taskkill /T /F`），显存还回去。
  如果引擎是外部先开的、不是插件拉起的，就不强杀，只记一条日志。
- 关闭状态下 `/v1/audio/speech` 与 `/dsh-gsv-local/tts` 一律返回 `503`，浏览器侧也不再发起合成。
- 喇叭按钮挂在 `conversation.input.left` 槽位，透明底 + `currentColor`，能与 `dsh-chat-wallpaper` 的底图共存。

### 修复
- `index.js` 里内置音色的注释是旧的（写 `female` 默认、还提到不存在的 `dfy`），改为 `ja` 默认。
- 语音关闭后 `/state` 的 `engine` 不再误报 `ready`。

### 已知
- 引擎冷启动约 20–30 秒。这段时间里点开只会看到「加载中」，第一句还念不出来。

## [0.3.1] - 2026-10-26

### 新增
- **内置默认音色，装上即可说话**：`assets/default-voice/` 带三段参考音频（压缩存放），
  `apply` 时若 `refAudio` / `promptText` 留空，自动解压到 `~/.dsh/gsv-local/voices/` 并预加载。
- `voice` 配置项：`ja`（默认，日语）/ `female` / `male`，填了 `refAudio` 就忽略。
- `scripts/setup.mjs` 新增「参考音色」检查项，报告内置音色是否可用。
- `NOTICE.md`：三段音色的来源与**法律定性**（哪段是演绎物、哪段来源链条最短）。

### 变更
- 不再直接分发第三方包里的原始音频文件，改为本仓库用 GPT-SoVITS 生成的音频，并注明它是演绎物。
- README 安装章节重写：补「clone 目录不要删」的警告（`add` 装的是链接，不是复制）与自检步骤。
- `package.json` 补 `repository` / `homepage` / `bugs`，`check` 脚本纳入 `scripts/setup.mjs`。

### 修复
- `refAudio` / `promptText` 留空不再被 `setup.mjs` 报成缺失。

## [0.3.0] - 2026-10-26

### 新增
- 内置音色资产与解压/预加载骨架。

## [0.2.0] - 2026-10-26

### 新增
- 插件首版：跟着 DSH 启停 GPT-SoVITS，9881 开 OpenAI 兼容端点，浏览器侧只念 `〔声〕` 那一行。
