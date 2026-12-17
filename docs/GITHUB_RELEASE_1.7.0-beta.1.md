# PrintFarm Assistant 1.7.0-beta.1

公开测试版新增真实轮廓“摆满”和可交互 3D 摆盘/刀路工作台；核心布局搜索继续由本地受保护组件执行，公开仓库只保留界面、任务编排与受保护接口。

## 下载

- `PrintFarmAssistant-v1.7.0-beta.1-win64-setup.exe`
- `SHA256SUMS.txt`
- `COMPONENT-SHA256SUMS.txt`
- `PrintFarmAssistant-1.7.0-beta.1.spdx.json`
- `RELEASE_NOTES_1.7.0-beta.1.md`
- `MIT-LICENSE.txt`
- `GPL-2.0.txt`
- `THIRD_PARTY_NOTICES.md`

## 本次重点

- 真实凹轮廓摆满、正反交错与 15° 角度细搜。
- 原布局/摆满/最省空间/最少支撑四方案对比与真实轮廓占用参考。
- 切片前 3D 摆盘、俯视/斜视及视角切换。
- 切片后真实刀路、层滑杆、走线类型和 Z 缝显示。
- `protected_core.exe` 升至 2.0.0，统一保护布局规划与紧凑装箱；组件缺失或篡改时拒绝执行，不回退明文实现。

## 说明

- 公开版继续开放切片工作台、批量切片和多色排盘；手办模式、悬浮助手与 AI 参数建议不启用。
- 安装包未代码签名，SmartScreen 可能提示未知发布者；请只从本仓库 Releases 下载并核对 SHA-256。
- Windows 10 1809 x64 及以上或 Windows 11 x64；按当前用户安装，不需要管理员权限。

完整说明见 `RELEASE_NOTES_1.7.0-beta.1.md`，校验值见 `SHA256SUMS.txt` 与 `COMPONENT-SHA256SUMS.txt`。
