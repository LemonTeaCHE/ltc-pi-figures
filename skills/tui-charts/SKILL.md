---
name: tui-charts
description: 指导 agent 使用 tui-figure JSON 生成图表、关系图和组合视图，并按内容选择 Mermaid 或图片，用于解释架构、流程、数据与空间关系，以及可视化分析和方案比较。
---

# 生成 JSON 图表与图形

先确定读者要理解的核心关系，再选择表达方式。多组件关系、多步交互、状态变化、数据趋势或空间布局优先用一张聚焦问题的图，配以简短解读；简单事实直接回答。

## 选择表达方式

| 要表达的内容 | 输出方式 |
| --- | --- |
| 数据比较、趋势、分布、区间、关系图，以及图形与文字、表格的组合 | `tui-figure` 代码块，内容为 JSON |
| 流程、时序、状态与类关系 | `mermaid` 代码块 |
| 真实外观、场景、示意插画 | 调用图片生成工具 |
| 真实视觉证据 | 使用已有图片或截图 |
| 逐项查阅精确值 | Markdown 表格；需要解释模式时组合图形 |

## 内容要求

- 每张图突出一个主要问题，正文简短解释图中的关系或结论。
- 标题、图例、坐标轴、单位、注释和节点标签使用回答语言，保留必要的代码标识符、产品名和标准单位。
- 数据、比例、尺度和结论保持一致；示意或示例数据明确标注，缺失值使用 `null`。
- 明确字段映射、单位和数据尺度，业务字段名按内容命名。

## JSON 图表

用组件描述内容、数据、关系与分组，插件负责测量、排版、字体、配色和边框。

1. 阅读 [组件语法](references/components.md)，调用 `tui_figure_schema` 获取完整 JSON Schema。
2. 根文档声明 `version`、`title` 与 `body`，按需提供 `description`。
3. 用 `stack`、`group` 组织内容，用 `text`、`status`、`table`、`plot`、`graph` 表达文字、状态、表格、数据与关系。
4. 按 Schema 声明组件属性。`plot` 明确数据、尺度和图层；`graph` 明确节点与连接关系。
5. 检查必需字段、枚举值、字段引用、定义域和节点标识。收到路径错误时修正对应字段，重新输出完整 JSON。
6. 使用顶层 `tui-figure` 代码块输出完整 JSON。

## Mermaid

按关系选择 `flowchart`、`sequenceDiagram`、`stateDiagram-v2`、`classDiagram`、`erDiagram` 或 `mindmap`。使用简短节点 ID 与回答语言的可见标签；复杂关系可拆分，窄终端优先纵向布局。

```mermaid
flowchart TD
  request[接收请求] --> check{缓存命中？}
  check -->|是| cached[返回缓存]
  check -->|否| compute[执行计算]
  compute --> save[写入缓存]
  save --> result[返回结果]
```
