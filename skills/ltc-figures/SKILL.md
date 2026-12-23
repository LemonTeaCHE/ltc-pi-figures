---
name: ltc-figures
description: Draw architecture, data, flow, and relationship diagrams using fenced svg or mermaid blocks when explaining multi-component structures, step-by-step interactions, state transitions, data comparisons, or spatial layouts.
---

# Drawing Diagrams

For multi-component structures, multi-step interactions, state transitions, data trends, or spatial layouts, prefer one focused diagram paired with a brief takeaway. Answer simple facts in plain text, and use Markdown tables for exact item-by-item lookup.

## Format Selection

- **Architecture diagrams, charts, comparisons, timelines, dashboards, spatial layouts, and custom graphics**: output a top-level fenced `svg` block.
- **Flowcharts, sequence diagrams, state machines, class diagrams, ER diagrams, and mind maps**: output a top-level fenced `mermaid` block.

## Authoring `svg`

- Always declare `viewBox="0 0 W H"` with enough outer padding to prevent clipped labels.
- Use standard semantic colors to distinguish data series and states, keep proportions and scales consistent with the conclusion, and mark illustrative data as an example.
- Write titles, axes, units, legends, and node labels in the response language while preserving necessary code identifiers and standard units.
- Use inline vector shapes and text only; do not reference external images, fonts, or remote resources.

## Authoring `mermaid`

- Choose `flowchart`, `sequenceDiagram`, `stateDiagram-v2`, `classDiagram`, `erDiagram`, or `mindmap` to match the relationship.
- Use short node IDs and labels in the response language. Split complex diagrams into multiple smaller ones, and prefer top-down layouts to avoid overly wide diagrams.
