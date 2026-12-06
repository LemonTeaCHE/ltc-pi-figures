# ltc-figures for Pi

Pi 终端风格图形渲染插件，支持直接渲染 `svg` 与 `mermaid` 代码块，并自动适配当前 Pi 主题配色与终端直角架构风格。

## 安装

需要 Pi ≥ 1.4.0。在仓库根目录执行：

```bash
npm install --omit=dev --legacy-peer-deps
pi install ./packages/ltc-figures
```

修改后执行 `/reload` 生效。

## 命令

| 命令 | 用途 |
| --- | --- |
| `/ltc-figures` / `/ltc-figures status` | 查看当前配置 |
| `/ltc-figures on` / `/ltc-figures off` | 开启 / 关闭图形渲染 |
| `/ltc-figures reset` | 恢复默认配置 |
| `/ltc-figures set <key>=<value> ...` | 修改配置项 |

## 技能

插件提供内置技能 `ltc-figures`，用于指导在回答中生成内联 `svg` 与 `mermaid` 代码块。

## 第三方许可

- [第三方许可](third-party/README.md)
