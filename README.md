# ltc-figures

**Terminal-style SVG and Mermaid figure renderer for [Pi](https://pi.dev) with automatic Pi theme adaptation.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Pi >= 1.4.0](https://img.shields.io/badge/Pi-%E2%89%A51.4.0-informational)](https://pi.dev)
[![Node >= 22.19.0](https://img.shields.io/badge/Node-%E2%89%A522.19.0-brightgreen)](https://nodejs.org)
[![Platform: macOS | Windows](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-lightgrey)](#requirements)

**English** | [简体中文](./README.zh-CN.md)

---

## Preview

Same raw `svg` / `mermaid` code block—automatically transformed from default web styling into your active Pi terminal theme (dark or light) with unified rectilinear TUI geometry:

| Diagram | Original | ltc-figures (Dark) | ltc-figures (Light) |
| --- | :---: | :---: | :---: |
| **SVG · Architecture** | ![Architecture browser](./previews/browser/01-architecture.png) | ![Architecture dark](./previews/dark/01-architecture.png) | ![Architecture light](./previews/light/01-architecture.png) |
| **SVG · Dashboard** | ![Dashboard browser](./previews/browser/05-dashboard.png) | ![Dashboard dark](./previews/dark/05-dashboard.png) | ![Dashboard light](./previews/light/05-dashboard.png) |
| **Mermaid · Sequence** | ![Sequence browser](./previews/browser/09-sequence.png) | ![Sequence dark](./previews/dark/09-sequence.png) | ![Sequence light](./previews/light/09-sequence.png) |
| **Mermaid · Mindmap** | ![Mindmap browser](./previews/browser/13-mindmap.png) | ![Mindmap dark](./previews/dark/13-mindmap.png) | ![Mindmap light](./previews/light/13-mindmap.png) |

> View all 13 examples in [`previews/`](./previews/README.md).

## Why ltc-figures?

**ltc-figures** lets the model output standard fenced `svg` and `mermaid` code blocks directly—with **zero extra burden on the model to learn terminal styling rules**.

`ltc-figures` intercepts those code blocks in-place inside Pi's transcript, sanitizes them, remaps arbitrary colors and geometry into your active Pi theme (dark or light) with a cohesive rectilinear TUI aesthetic, and renders them natively in your terminal.

## Features

- **Zero-overhead standard code blocks**: Intercepts top-level fenced `svg` and `mermaid` blocks automatically (shielding them cleanly from Pi's built-in text Mermaid transform without requiring manual settings tweaks).
- **Automatic Pi theme & TUI restyling**: Reads your active Pi theme in real time, derives neutral surfaces and series palettes in OKLCH space, and harmonizes both Mermaid diagrams and arbitrary model-authored SVGs into crisp rectilinear terminal graphics.
- **Broad terminal graphics protocol support**:
  - **Kitty & iTerm2**: 2× HiDPI rasterization (Kitty, Ghostty, iTerm2, WezTerm, etc.).
  - **Sixel**: Auto-enabled on Windows Terminal (`WT_SESSION`) using 6-bit perceptual median-cut quantization and cell-aligned strips.
  - **Graceful fallback**: On terminals without inline graphics support, `mermaid` falls back to terminal Unicode/ASCII rendering and `svg` renders as a normal code block.
- **Process isolation & SVG sanitization**: Rasterization runs in an isolated worker child process with memory (`192 MB`) and timeout (`20s`) guards, paired with a strict SVG sanitizer that blocks scripts, event handlers, `<foreignObject>`, and external resource references.
- **Built-in skill**: Ships with the `ltc-figures` skill (`/skill:ltc-figures`) to guide the model on choosing between `svg` and `mermaid` when diagrams add clarity.

## Comparison with Similar Pi Extensions

The Pi ecosystem offers several diagram and visualization extensions with different trade-offs:

| Extension | Input / Authoring | Terminal Rendering | Theme & SVG Remapping | External Runtime |
| --- | --- | --- | --- | --- |
| **ltc-figures** *(this repo)* | Standard fenced `svg` & `mermaid` blocks (no custom DSL or tool calls) | Inline graphics (**Kitty**, **iTerm2** 2× HiDPI, **Sixel** on Windows Terminal) + Mermaid text fallback | Automatic Pi dark/light OKLCH theme remapping & terminal rectilinear restyling for **both** Mermaid and arbitrary SVG | None (fully local) |
| **Pi built-in Mermaid** | Standard fenced `mermaid` blocks | Unicode/ASCII text art in TUI | Pi ANSI theme colors (Mermaid only) | None (built-in) |
| [`@dimasorik/pi-mermaid`](https://github.com/dimasorik/pi-mermaid) | Standard fenced `mermaid` blocks *(requires disabling Pi's built-in Mermaid)* | Inline graphics (Kitty, iTerm2) + Unicode/ASCII fallback | Pi theme colors (Mermaid only) | None (fully local) |
| [`@narumitw/pi-illustrate`](https://github.com/narumiruna/pi-extensions) | Agent tool calls (`illustrate_mermaid`, `illustrate_svg`) | Inline graphics (Kitty protocol only) | Pi light/dark theme for Mermaid; previews static SVG as-is | None (fully local) |
| [`Michaelliv/pi-charts`](https://github.com/Michaelliv/pi-charts) | Agent tool calls with Apache ECharts JSON schema (12 chart types) | Inline preview + exported PNG/SVG files | ECharts option styling | `charts-cli` / ECharts |
| [`@mcuste/pi-diagram`](https://github.com/mcuste/pi-diagram) | Agent tool calls writing D2 syntax | Unicode/ASCII + SVG/PNG outputs | D2 themes | External `d2` CLI (`>= 0.8.0`) |
| [`pi-mermaid-server`](https://github.com/wdyky/mermaid-server) / [`pi-k-excalidraw`](https://github.com/kostyay/pi-k-excalidraw) | Agent tool calls (Mermaid files / Excalidraw whiteboard) | External local browser / Webview UI (interactive editing) | Browser / Excalidraw UI theme | Local web server / browser |

## Requirements

- **Pi**: `>= 1.4.0`
- **Node.js**: `>= 22.19.0`
- **OS**: macOS or Windows
- **Terminal**: A terminal supporting Kitty graphics (Kitty, Ghostty, WezTerm), iTerm2 inline images (iTerm2, WezTerm), or Sixel (Windows Terminal)

## Installation

### From npm (Recommended)

```bash
pi install npm:ltc-figures
```

### From GitHub

```bash
pi install git:github.com/LemonTeaCHE/ltc-pi-figures
```

### Try once

```bash
pi -e npm:ltc-figures
```

### From local source

```bash
git clone https://github.com/LemonTeaCHE/ltc-pi-figures.git
cd ltc-pi-figures
npm install --omit=dev --legacy-peer-deps
pi install .
```

Run `/reload` inside Pi after installing or updating. To uninstall, run `pi remove npm:ltc-figures`.

## Usage & Configuration

Once enabled, no extra commands are needed—whenever the model outputs a fenced `svg` or `mermaid` block, `ltc-figures` renders it inline as soon as streaming completes. You can also invoke the bundled skill explicitly with `/skill:ltc-figures`.

### Slash Commands

| Command | Description |
| --- | --- |
| `/ltc-figures` or `/ltc-figures status` | Show current configuration and config file path |
| `/ltc-figures on` / `/ltc-figures off` | Enable or disable figure rendering and save |
| `/ltc-figures reset` | Reset all settings to defaults |
| `/ltc-figures set <key>=<value> ...` | Update one or more settings and save |

### Settings

Configuration is persisted to `~/.pi/agent/ltc-figures.json` (or `$PI_CODING_AGENT_DIR/ltc-figures.json`):

| Key | Values | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `on` \| `off` | `on` | Master toggle for figure rendering |
| `language` | `zh` \| `en` | `zh` | Language for command notifications and status messages |
| `svg.enabled` | `on` \| `off` | `on` | Enable inline rendering for `svg` code blocks |
| `mermaid.enabled` | `on` \| `off` | `on` | Enable inline rendering for `mermaid` code blocks |

Example:

```text
/ltc-figures set language=en svg.enabled=on mermaid.enabled=on
```

### Graphics Protocol Override

Graphics protocol detection is automatic. You can override detection via an environment variable if needed:

```bash
PI_IMAGE_PROTOCOL=kitty   # Options: kitty | iterm2 | sixel | none
```

## Third-Party Dependencies

`ltc-figures` is built on the following open-source runtime packages:

| Package | Purpose | License |
| --- | --- | --- |
| [`@resvg/resvg-js`](https://github.com/yisibl/resvg-js) *(optional)* | High-DPI SVG rasterization in the isolated worker process | [MPL-2.0](./third-party/resvg-js-LICENSE) |
| [`pele`](https://github.com/obsidianmd/pele) | Local Mermaid diagram layout engine (Mermaid → SVG) | MIT |
| [`lovely-mermaid`](https://github.com/xl0/lovely-mermaid) | Terminal Unicode/ASCII fallback renderer for Mermaid diagrams | [Apache-2.0](./third-party/lovely-mermaid-LICENSE) |
| [`marked`](https://github.com/markedjs/marked) | Markdown tokenization and fenced code-block shielding | [MIT](./third-party/marked-LICENSE) |
| [`@xmldom/xmldom`](https://github.com/xmldom/xmldom) | SVG XML DOM parsing and serialization | MIT |
| [`css-tree`](https://github.com/csstree/csstree) | Parsing and rewriting embedded SVG `<style>` CSS | MIT |
| [`css-select`](https://github.com/fb55/css-select) | CSS selector matching during SVG theme remapping | BSD-2-Clause |
| [`specificity`](https://github.com/keeganstreet/specificity) | CSS selector specificity calculation for SVG style resolution | MIT |
| [`color`](https://github.com/Qix-/color) | Color parsing, conversion, and contrast calculation | MIT |
| [`fontkit`](https://github.com/foliojs/fontkit) | System font metrics inspection for crisp SVG text layout | MIT |
| [`proper-lockfile`](https://github.com/moxystudio/node-proper-lockfile) | File locking for atomic configuration persistence | MIT |

Host packages `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` are declared as `peerDependencies` and supplied by Pi at runtime. See [third-party/README.md](./third-party/README.md) for bundled third-party license notices.

## License

[MIT License](./LICENSE) © 2026 LemonTeaCHE
