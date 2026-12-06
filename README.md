# ltc-figures for Pi

Pi 终端风格图表绘制插件。配色跟随 Pi 当前主题，在聊天正文中渲染声明式 JSON 组件图形（`tui-figure`）与 Mermaid 图表（`mermaid`）。

## 安装

需要 Pi ≥ 1.4.0。在仓库根目录执行：

```bash
npm install --omit=dev --legacy-peer-deps
pi install ./packages/ltc-figures
```

修改源码或配置文件后执行 `/reload`。

## 功能

- 声明式组件图形（`tui-figure` 代码块）：通过 JSON 描述文字、状态、表格、数据图表、关系图与嵌套组合，插件负责测量、换行、布局、终端字号、主题配色、隔离外框与 SVG 生成。数据系列使用当前主题的 `accent`、`mdLink`、`syntaxType`、`success`、`warning`、`error` 颜色；关系图使用 Dagre 拓扑布局。
- Mermaid 图表（`mermaid` 代码块）：在支持图片的终端通过 Pele 生成终端风格 SVG 并光栅化展示，图片能力不可用或渲染失败时通过 lovely-mermaid 回退字符图或源码。
- `tui_figure_schema` 工具与 [`tui-charts` skill](./skills/tui-charts/SKILL.md)：向模型提供与运行时校验共用的 JSON Schema 及图表选用指南。
- 独立子进程渲染队列：组件布局、Mermaid 转换、SVG 呈现与 PNG 光栅化在共享子进程队列中执行（队列上限 32 任务 / 8 MiB 输入，单项限时 20 秒，V8 堆上限 192 MiB，空闲 30 秒退出）。
- 与 `ltc-tui` 协同：同时安装 `ltc-tui` 时，渲染后的图表自动注册到共享图形存储，支持点击或通过 `/ltc-tui figures` 在全屏图形检查器中缩放、平移及查看原始源码；单独安装 `ltc-figures` 时可独立渲染正文图表。

## 命令与配置

配置文件位于 `<agent-dir>/ltc-figures.json`（默认 `~/.pi/agent/ltc-figures.json`，可通过 `PI_CODING_AGENT_DIR` 指定）。

| 命令 | 用途 |
| --- | --- |
| `/ltc-figures` / `/ltc-figures status` | 查看当前配置与配置文件路径 |
| `/ltc-figures on` / `/ltc-figures off` | 开启 / 关闭终端图表渲染 |
| `/ltc-figures reset` | 恢复默认配置 |
| `/ltc-figures set <key>=<value> ...` | 修改配置项（`enabled`、`language`、`figures.enabled`、`mermaid.enabled`） |
