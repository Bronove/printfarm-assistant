# SHA-256 · 1.7.0-beta.1

## 安装包

```text
275CDD581D58021A4390D38D9F9A22E560EC68E748FE13D8695C578FBE025043  PrintFarmAssistant-v1.7.0-beta.1-win64-setup.exe
```

安装包大小：304,852,305 字节。

## 主要组件

```text
a12a128dbe783fb125e4d7f1017a5ae60e22ce9d29e9e9fde8c1f83b110849c6  PrintFarmAssistant.exe
0bda2222275d7bb8585dff1aaa2da6a80f4fe90c3af77284e992cf650e241460  protected_core.exe
1eec1697cf283fe96ff4aa06018bef105cb8d1b1d4c36c336391e987ce53e048  step_converter.exe
1cc8198ad62e7792f9b6e34c84993504f431b5d90fe81c0c733f0b038bbdb510  tuozhu-mcp.exe
```

`protected_core.exe` 报告版本 `2.0.0`、协议 `printfarm-layout/2`，能力位包含
`multicolor`、`multicolor-validate`、`min-support`、`layout-preview`、
`layout-candidates`、`layout-fill`、`fill-plan`、`packing` 和 `mesh-summary`。

`protected_core.sha256` 随安装包落盘，由软件在调用受保护能力前校验。组件缺失、
哈希不一致、旧协议或旧核心版本会被拒绝。
