# ltc-figures for Pi

Pi 终端风格图表绘制插件，支持直接渲染 `svg` 与 `mermaid` 代码块，并自动转换为当前 Pi 主题配色与终端直角设计风格。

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
| `/ltc-figures on` / `/ltc-figures off` | 开启 / 关闭图表渲染 |
| `/ltc-figures reset` | 恢复默认配置 |
| `/ltc-figures set <key>=<value> ...` | 修改配置项 |

## 第三方许可

- [第三方许可](third-party/README.md)
