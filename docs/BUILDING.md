# 构建说明

公开仓库构建切片工作台、3D 视图、批量切片界面以及受保护组件的调用壳。
真实轮廓摆满、布局候选、紧凑装箱、多色规划/检修、最省空间、最少支撑和
Bambu 桌面自动化实现由独立编译组件提供，算法源码不包含在本仓库。
公开前端使用 `vite build --mode public` 构建；该模式会关闭 AI 参数建议入口，
并使用不含手办模式的工作区定义。

## 环境

- Windows 11 x64
- Python 3.12 x64
- Node.js 20 或更新版本
- Inno Setup 6
- 可用的 Bambu Studio 安装
- Microsoft Edge / WebView2

## 安装依赖

```powershell
cd app\ui_v2
npm ci
python -m pip install -r requirements.txt
```

## 测试

```powershell
npm run test:core
npm run test:backend
npm run test:quality
npm run test:ui
npm run build
.\build_v2.ps1 -NoFrontendBuild
npm run test:e2e:packaged
```

公开测试不附带任何真实模型。基础 STL 测试会在临时目录运行时生成简单
几何体；STEP 深度测试仅在开发者本机存在私有测试文件时运行。

`app/ui_v2/headless_core.py` 是发布时从经过审核的旧内核方法中提取的无界面
代码，不包含多色排盘算法、手办或悬浮助手。维护者可以用主项目中的
`scripts/extract_headless_core.py` 和 `scripts/assemble_public_repo.ps1`
重新生成，禁止直接把完整旧界面文件复制到公开仓库。

`app/ui_v2/protected_core.exe` 通过版本化 JSON 协议执行布局预览、候选比较、
真实轮廓摆满实例导出、矩形装箱、多色规划与切片检修。公开壳
`layout_preview.py` 与 `bambu_cli/pack.py` 只负责校验、转发和解析结果；
`protected_core_client.py` 复用常驻核心进程，避免每次预览重复启动解包。

主程序会校验同目录的 `protected_core.sha256`，并检查 `printfarm-layout/2`
协议、核心版本 `2.0.0` 和能力列表。组件缺失、被篡改或不兼容时，对应受保护
能力会明确失败，不回退到明文算法。公开仓库只保存编译产物、校验清单和传输
代理，不保存 `protected_core.py`、原始 `layout_preview.py` 搜索实现或原始
`pack.py` 装箱实现。

## 构建安装器

```powershell
.\build_inno_installer.ps1 -Version 1.7.0-beta.1 -Channel public
npm run test:installer:inno
```

发布前必须重新计算 SHA-256，并确认安装包不包含：

- 用户模型或切片结果；
- `config.json`、`usage.json`、日志；
- API Key、访问令牌或其他凭据；
- Gmsh 动态库在主程序目录中的副本；
- 摆盘搜索、装箱或多色私有算法源码、`protected_core.py` 或可还原的核心 PYZ。

## STEP 转换器

`step_converter.exe` 是独立 GPL 组件。主程序只通过子进程调用它，不链接
Gmsh。发布时必须在 `licenses` 中保留 GPL 正文和第三方声明。
