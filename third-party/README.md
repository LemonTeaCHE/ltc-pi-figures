# Third-party notices

## Dagre and Graphlib

Component relationship diagrams use **@dagrejs/dagre** (`^1.1.8`) and its transitive dependency **@dagrejs/graphlib** (`2.2.4`):

- Upstream: https://github.com/dagrejs/dagre and https://github.com/dagrejs/graphlib.
- Both packages use the MIT License with the same Chris Pettitt copyright notice; full text is bundled in [`dagre-LICENSE`](./dagre-LICENSE).

`figures/graph.ts` measures labels and uses compound multigraph layout to place nodes and route directed edges. The plugin owns typography, theme colors and SVG generation. Model identifiers are mapped to private layout keys, preserving arbitrary identifiers, parallel edges and self-links.

## lovely-mermaid

Local terminal diagrams use the runtime dependency **lovely-mermaid** (`^0.3.3`):

- Upstream: https://github.com/xl0/lovely-mermaid
- License: Apache-2.0; the full license is bundled in [`lovely-mermaid-LICENSE`](./lovely-mermaid-LICENSE).

`charts/mermaid.ts` renders Mermaid source as terminal characters and owns direction selection, source fallback and the bounded cache.

## marked

Markdown figure candidates are lexed with the explicit runtime dependency **marked** (`^18.0.11`):

- Upstream: https://github.com/markedjs/marked
- License: MIT (Copyright (c) 2018+, MarkedJS; Copyright (c) 2011-2018, Christopher Jeffrey). The complete package notices, including the Markdown notice, are bundled in [`marked-LICENSE`](./marked-LICENSE).

`charts/chart-controller.ts` uses an independent lexer for component-figure candidates without changing global lexer settings. It preserves the host Markdown instance and its full-block transform; cached Pi `Image` output replaces supported figure blocks.

## resvg-js

PNG generation uses the optional dependency **@resvg/resvg-js** (`^2.6.2`), loaded lazily inside `charts/figure-worker.mjs` and driven by `charts/figure-raster.ts`:

- Upstream and source: https://github.com/yisibl/resvg-js (release source: https://github.com/yisibl/resvg-js/tree/v2.6.2).
- License: MPL-2.0; full text is bundled in [`resvg-js-LICENSE`](./resvg-js-LICENSE).
- The dependency and its platform-specific native addon are obtained through npm. This project does not modify or vendor their source or binaries. Their source and notices remain available from the upstream repository and installed packages.
- The native addon aborts the process instead of raising when it cannot allocate a filter, pattern or mask buffer, so `charts/figure-raster.ts` runs it in a child process and `shared/figure-geometry.mjs` rejects documents whose regions are scaled far beyond the canvas.

Missing rasterizer/native addon, unsupported terminal image capabilities, geometry outside the raster budget and failed rasterization leave the original source visible.
