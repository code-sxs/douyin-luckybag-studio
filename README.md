# 福袋工作台（douyin-luckybag-studio）

抖音直播间「福袋」（官方抽奖挂件）的自动识别与参与工作台。多账号并行、条件筛选与成本硬闸、踩点参与 + 驻留核对、拟人化调度、数据看板。

> **工程代号**：`douyin-luckybag-studio`　**产品名**：福袋工作台　**当前版本**：见 `package.json`
>
> 完整设计、配置字段、架构数据流、识别策略、踩坑清单、合规风险与接手路径，**请读 [`docs/HANDOFF.md`](docs/HANDOFF.md)——那是本项目的唯一事实来源（源码优先）**。
>
> 产品规划与商业计划：[`docs/PRODUCT-ROADMAP.md`](docs/PRODUCT-ROADMAP.md)（下一步 / 未完成功能清单 / Non-Goals）· [`docs/COMMERCIAL-PLAN.md`](docs/COMMERCIAL-PLAN.md)（合规优先的商业化计划）。参与贡献前请先读 [`CONTRIBUTING.md`](CONTRIBUTING.md)。

## 快速开始

```bash
npm install        # 内网环境需配置 electron / electron-builder 二进制下载镜像
npm run typecheck  # 类型检查（node + web）
npm run dev        # 开发调试
npm run build      # 构建到 out/
npm run pack:exe   # 打包便携版 exe 到 release/
```

首次启动是空配置：需在「账号」页扫码登录（强制有头浏览器），再在「任务」页配置策略。默认「貔貅模式」只参与完全免费的评论/关注型福袋，零消耗。

## 技术栈

Electron 33 + electron-vite + Vue 3 + Naive UI + Pinia + TypeScript；自动化内核为 `playwright-core`（每账号独立 Chromium 进程 + 独立 profile）。渲染端路由为 hash 模式，打包后 `file://` 加载不白屏。

## 安全与合规（务必先读）

- 本工具为**个人学习研究性质**的自动化脚本集合，抖音服务协议通常限制自动化参与活动；禁止用于批量刷奖、账号农场、绕过风控/人机验证或商业代抢。
- 命中人机验证会熔断并等待人工介入，**禁止自动重试绕过**（封号风险）。
- 貔貅模式与落点校验是安全下限，不要为短期效果放宽。粉丝团/钻石福袋存在真实扣费风险。
- 任何真机验证请先用测试账号 + 隔离 profile，并先只跑到「识别」阶段。详细见 `docs/HANDOFF.md` 第十二章。

本仓库为脱敏后的纯源码交付：不含任何登录态、profile、真实昵称/账号 ID 或运行数据。
