# ltc-figures

**面向 [Pi](https://pi.dev) 的终端风格 SVG 与 Mermaid 图形渲染插件，自动适配当前 Pi 主题配色。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Pi >= 1.4.0](https://img.shields.io/badge/Pi-%E2%89%A51.4.0-informational)](https://pi.dev)
[![Node >= 22.19.0](https://img.shields.io/badge/Node-%E2%89%A522.19.0-brightgreen)](https://nodejs.org)
[![Platform: macOS | Windows](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-lightgrey)](#环境要求)

[English](./README.md) | **简体中文**

---

## 效果预览

同一份模型直接输出的原始 `svg` / `mermaid` 代码块，无需额外提示词约定，自动从常规网页样式映射为当前 Pi 暗色 / 亮色主题与终端直角风格：

| 图表类型 | 原始样式 | ltc-figures（暗色） | ltc-figures（亮色） |
| --- | :---: | :---: | :---: |
| **SVG · 分层架构图** | ![架构图 原始](./previews/browser/01-architecture.png) | ![架构图 暗色](./previews/dark/01-architecture.png) | ![架构图 亮色](./previews/light/01-architecture.png) |
| **SVG · 监控仪表盘** | ![仪表盘 原始](./previews/browser/05-dashboard.png) | ![仪表盘 暗色](./previews/dark/05-dashboard.png) | ![仪表盘 亮色](./previews/light/05-dashboard.png) |
| **Mermaid · 时序图** | ![时序图 原始](./previews/browser/09-sequence.png) | ![时序图 暗色](./previews/dark/09-sequence.png) | ![时序图 亮色](./previews/light/09-sequence.png) |
| **Mermaid · 思维导图** | ![思维导图 原始](./previews/browser/13-mindmap.png) | ![思维导图 暗色](./previews/dark/13-mindmap.png) | ![思维导图 亮色](./previews/light/13-mindmap.png) |

> 查看全部 13 组完整预览：[`previews/`](./previews/README.md)。

## 为什么选择 ltc-figures？

**ltc-figures** 完全由模型按常规方式直接输出标准 `svg` 或 `mermaid` 围栏代码块——**无需额外加重模型理解终端风格规范的负担**。

插件会在 Pi 对话流中就地接管这些代码块，自动完成安全净化、Pi 明暗主题配色重映射（OKLCH 色彩空间）与终端直角框线风格统一，并直接在终端内高质量渲染。

## 核心特性

- **零负担接管标准代码块**：自动拦截顶层 `svg` 与 `mermaid` 代码块（并自动屏蔽 Pi 内置文本 Mermaid 转换，无需手动修改设置避免冲突）。
- **自动跟随 Pi 主题与 TUI 风格化**：实时读取当前 Pi 明暗主题，在 OKLCH 空间派生中性画布、面板与数据色阶，将 Mermaid 与任意模型自绘 SVG 统一映射为清晰锐利的直角终端风格。
- **多终端图形协议支持**：
  - **Kitty / iTerm2**：支持 2× HiDPI 光栅化渲染（Kitty、Ghostty、iTerm2、WezTerm 等）。
  - **Sixel**：在 Windows Terminal（`WT_SESSION`）下自动启用，采用 6-bit 感知中位切分量化与按行切片输出。
  - **优雅降级**：不支持图形协议的终端中，`mermaid` 自动降级为终端字符图渲染，`svg` 保持正常代码块显示。
- **进程隔离与安全净化**：光栅化在独立子进程中运行（带 `192 MB` 内存上限与 `20s` 超时保护），内置严格 SVG 净化器，阻断脚本、事件属性、`<foreignObject>` 与外部资源引用。
- **内置技能引导**：附带 `ltc-figures` 技能（`/skill:ltc-figures`），在适合用图表达时引导模型选择 `svg` 或 `mermaid`。

## 与同类 Pi 插件对比

Pi 生态中已有多个不同定位的图表与可视化插件，下表从输入方式、终端渲染与主题适配维度做客观对比：

| 插件 | 输入与调用方式 | 终端渲染与协议 | 主题与 SVG 风格重映射 | 外部运行时依赖 |
| --- | --- | --- | --- | --- |
| **ltc-figures**（本项目） | 直接拦截标准 `svg` / `mermaid` 代码块（无自定义 DSL 或工具调用负担） | 终端内联图像（**Kitty**、**iTerm2** 2× HiDPI、Windows Terminal **Sixel**）+ Mermaid 文本降级 | 自动对齐 Pi 明暗主题（OKLCH）并统一终端直角风格，**同时覆盖** Mermaid 与任意模型自绘 SVG | 无（完全本地） |
| **Pi 内置 Mermaid** | 标准 `mermaid` 代码块 | 终端 Unicode/ASCII 字符图 | Pi 主题 ANSI 配色（仅 Mermaid） | 无（内置） |
| [`@dimasorik/pi-mermaid`](https://github.com/dimasorik/pi-mermaid) | 标准 `mermaid` 代码块（需手动关闭 Pi 内置 Mermaid） | 终端内联图像（Kitty、iTerm2）+ Unicode/ASCII 降级 | 跟随 Pi 主题配色（仅 Mermaid） | 无（完全本地） |
| [`@narumitw/pi-illustrate`](https://github.com/narumiruna/pi-extensions) | Agent 工具调用（`illustrate_mermaid`、`illustrate_svg`） | 终端内联图像（仅 Kitty 协议） | Mermaid 跟随 Pi 明暗主题；静态 SVG 按原样预览 | 无（完全本地） |
| [`Michaelliv/pi-charts`](https://github.com/Michaelliv/pi-charts) | Agent 工具调用，传入 Apache ECharts JSON Schema（12 类统计图表） | 内联预览 + 导出 PNG/SVG 文件 | 依赖 ECharts 配置样式 | `charts-cli` / ECharts |
| [`@mcuste/pi-diagram`](https://github.com/mcuste/pi-diagram) | Agent 工具调用，编写 D2 声明式语法 | Unicode/ASCII + SVG/PNG 输出 | D2 主题 | 外部 `d2` CLI（`>= 0.8.0`） |
| [`pi-mermaid-server`](https://github.com/wdyky/mermaid-server) / [`pi-k-excalidraw`](https://github.com/kostyay/pi-k-excalidraw) | Agent 工具调用（Mermaid 文件 / Excalidraw 白板） | 外部本地浏览器 / Webview 窗口（支持交互编辑） | 浏览器 / Excalidraw 界面主题 | 本地 Web 服务 / 浏览器 |

## 环境要求

- **Pi**：`>= 1.4.0`
- **Node.js**：`>= 22.19.0`
- **操作系统**：macOS 或 Windows
- **终端**：支持 Kitty（Kitty、Ghostty、WezTerm）、iTerm2（iTerm2、WezTerm）或 Sixel（Windows Terminal）图形协议的终端

## 安装

### 通过 npm 安装（推荐）

```bash
pi install npm:ltc-figures
```

### 通过 GitHub 安装

```bash
pi install git:github.com/LemonTeaCHE/ltc-pi-figures
```

### 单次试用

```bash
pi -e npm:ltc-figures
```

### 本地源码安装

```bash
git clone https://github.com/LemonTeaCHE/ltc-pi-figures.git
cd ltc-pi-figures
npm install --omit=dev --legacy-peer-deps
pi install .
```

安装或更新后，在 Pi 会话中执行 `/reload` 生效。卸载可执行 `pi remove npm:ltc-figures`。

## 使用与配置

启用后无需额外操作：当模型在回答中输出 `svg` 或 `mermaid` 代码块时，插件会在流式生成完成后自动就地渲染为终端图形。也可以通过 `/skill:ltc-figures` 显式调用内置技能。

### 命令

| 命令 | 用途 |
| --- | --- |
| `/ltc-figures` 或 `/ltc-figures status` | 查看当前配置与配置文件路径 |
| `/ltc-figures on` / `/ltc-figures off` | 开启 / 关闭图形渲染并保存配置 |
| `/ltc-figures reset` | 恢复全部默认配置 |
| `/ltc-figures set <key>=<value> ...` | 修改一项或多项配置并保存 |

### 配置项

配置文件默认位于 `~/.pi/agent/ltc-figures.json`（若设置了 `PI_CODING_AGENT_DIR`，则位于对应目录下）：

| 配置项 | 可选值 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `on` \| `off` | `on` | 图形渲染总开关 |
| `language` | `zh` \| `en` | `zh` | 命令提示与状态文本语言 |
| `svg.enabled` | `on` \| `off` | `on` | 是否接管渲染 `svg` 代码块 |
| `mermaid.enabled` | `on` \| `off` | `on` | 是否接管渲染 `mermaid` 代码块 |

示例：

```text
/ltc-figures set language=en svg.enabled=on mermaid.enabled=on
```

### 终端图形协议覆盖

插件默认自动检测终端图形协议。如需手动指定或排查问题，可通过环境变量覆盖：

```bash
PI_IMAGE_PROTOCOL=kitty   # 可选：kitty | iterm2 | sixel | none
```

## 第三方依赖

`ltc-figures` 基于以下开源运行时依赖构建：

| 依赖包 | 用途 | 许可协议 |
| --- | --- | --- |
| [`@resvg/resvg-js`](https://github.com/yisibl/resvg-js) *（可选依赖）* | 在独立子进程中执行高 DPI SVG 光栅化 | [MPL-2.0](./third-party/resvg-js-LICENSE) |
| [`pele`](https://github.com/obsidianmd/pele) | 本地 Mermaid 图表排版引擎（Mermaid → SVG） | MIT |
| [`lovely-mermaid`](https://github.com/xl0/lovely-mermaid) | Mermaid 终端 Unicode/ASCII 字符图降级渲染 | [Apache-2.0](./third-party/lovely-mermaid-LICENSE) |
| [`marked`](https://github.com/markedjs/marked) | Markdown 词法解析与围栏代码块屏蔽 | [MIT](./third-party/marked-LICENSE) |
| [`@xmldom/xmldom`](https://github.com/xmldom/xmldom) | SVG XML DOM 解析与序列化 | MIT |
| [`css-tree`](https://github.com/csstree/csstree) | SVG 内嵌 `<style>` CSS 解析与重写 | MIT |
| [`css-select`](https://github.com/fb55/css-select) | SVG 主题重映射时的 CSS 选择器匹配 | BSD-2-Clause |
| [`specificity`](https://github.com/keeganstreet/specificity) | SVG 样式层叠中的 CSS 选择器优先级计算 | MIT |
| [`color`](https://github.com/Qix-/color) | 颜色解析、空间转换与对比度计算 | MIT |
| [`fontkit`](https://github.com/foliojs/fontkit) | 读取系统字体度量以优化 SVG 文本排版清晰度 | MIT |
| [`proper-lockfile`](https://github.com/moxystudio/node-proper-lockfile) | 配置文件原子写入时的文件锁 | MIT |

宿主包 `@earendil-works/pi-coding-agent` 与 `@earendil-works/pi-tui` 声明为 `peerDependencies`，由 Pi 在运行时提供。随包附带的第三方许可文本见 [third-party/README.md](./third-party/README.md)。

## 许可协议

[MIT License](./LICENSE) © 2026 LemonTeaCHE
