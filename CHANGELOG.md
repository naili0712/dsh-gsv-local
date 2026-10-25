# 变更记录

格式跟 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 走，版本号跟语义化版本。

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
