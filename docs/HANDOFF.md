# 福袋工作台（douyin-luckybag-studio）交接文档

> 版本：1.0.1004 ｜ 文档日期：2026-11-11
> 适用范围：本仓库源码（`electron/`、`src/`、`scripts/`、`resources/`）。不含运行时数据、不含登录态。
> 事实来源：源码优先。本文所有字段名、默认值、阈值、通道名均以 `electron/main/core/*` 与 `package.json` 实际内容为准；与上一任开发者口头/笔记描述冲突之处，已在文中标注「源码为准」。

---

## 一、项目定位与技术栈

### 1.1 项目定位

抖音直播间「福袋」（官方抽奖挂件）的**自动识别与参与工作台**。核心能力：

- **多账号并行**：每个账号独立浏览器 profile（独立 Chromium 进程 + 独立 userDataDir），互不干扰登录态；
- **条件筛选与成本硬闸**：按福袋参与条件（评论 / 关注 / 粉丝团 / 钻石 / 超级福袋）与抖币成本决策是否参与，默认「貔貅模式」强制零消耗；
- **踩点参与 + 驻留核对**：不抢刚开的新福袋，选择剩余 20~40s 的窗口进入参与，参与后留在房间等开奖、核对结果再离开；
- **拟人化调度**：随机延迟、安静时段、计划休息、每日活跃上限；
- **数据看板**：参与记录、今日抖币/中奖/活跃分钟、福袋池、日志中心。

工程代号 `douyin-luckybag-studio`，产品名「福袋工作台」，`appId = com.marvis.douyinluckybag`。

### 1.2 技术栈

| 层 | 技术 | 版本（`package.json`） |
| --- | --- | --- |
| 桌面壳 | Electron | `^33.3.0` |
| 构建 | electron-vite | `^2.3.0` |
| 打包 | electron-builder | `^25.1.8`（Windows portable，x64） |
| 渲染框架 | Vue 3 + Vue Router 4 | `^3.5.13` / `^4.5.0`（路由 **hash 模式**） |
| UI 组件库 | Naive UI | `^2.40.3` |
| 状态管理 | Pinia | `^2.3.0` |
| 语言 | TypeScript | `^5.7.2`（`vue-tsc` 做渲染端类型检查） |
| 自动化内核 | playwright-core | `^1.49.1`（`launchPersistentContext`，非 `playwright` 全量包） |

关键取舍：
- 只用 `playwright-core`，不下载 Playwright 自带浏览器也可以走本机 Chrome/Edge（`browserChannel` 可切）。
- 视觉兜底用**页面内 canvas** 做像素运算，**不引入 sharp / opencv4nodejs**（原生依赖会让打包体积暴涨且安装易失败）。
- 渲染端路由必须 hash 模式，打包后 `file://` 加载才不白屏。

---

## 二、完整目录结构与文件职责

### 2.1 根目录

| 路径 | 职责 |
| --- | --- |
| `package.json` | 工程名/版本/脚本/依赖。`main` 指向 `./out/main/index.js`。 |
| `package-lock.json` | 依赖锁定。 |
| `electron.vite.config.ts` | 三段式构建配置：`main`（入口 `electron/main/index.ts`）、`preload`（入口 `electron/preload/index.ts`）、`renderer`（`root = src/`，别名 `@ -> src/`，插件 `@vitejs/plugin-vue`）。main/preload 均挂 `externalizeDepsPlugin()`。 |
| `electron-builder.yml` | 打包配置：`appId`、`productName`、`directories.output = release`、`files = out/** resources/** package.json`、`asarUnpack: resources/**`、Windows `portable` x64、`publish: null`（不签名、不自动更新）、`npmRebuild: false`。 |
| `tsconfig.json` | 仅做 project references，指向 `tsconfig.node.json` 与 `tsconfig.web.json`。 |
| `tsconfig.node.json` | 主进程/预加载 TS 配置（Node 环境）。 |
| `tsconfig.web.json` | 渲染端 TS 配置（DOM + Vue）。 |
| `.gitignore` | 本次交接新增，排除构建产物与运行数据（见第十三章）。 |
| `docs/HANDOFF.md` | **本文档**。 |

### 2.2 `electron/`（主进程 + 预加载）

| 文件 | 行数级 | 职责 |
| --- | --- | --- |
| `electron/main/index.ts` | ~145 | 主进程入口。创建 `dataDir = app.getPath('userData')/data`；实例化 `ConfigStore` → `Logger` → `StatsCenter` → `AccountManager`；创建 `BrowserWindow`（`webPreferences.preload = ../preload/index.js`）；注册 IPC；处理窗口/退出策略。 |
| `electron/main/ipc.ts` | 169 | **所有 IPC 通道集中注册**，通过 `AppContext` 注入 `store / logger / stats / accounts / dataDir / getWindow`，便于统一审计。同时把 Logger / Stats / AccountManager 的事件转发为渲染端可订阅的 IPC 事件。 |
| `electron/main/core/types.ts` | 387 | 全局纯类型，**禁止引入 Node/浏览器 API**。含 `RequirementType`、`ParticipateResult`、`AccountStatus`、`RoomState`、`LuckyBagSnapshot`、`ParticipationRecord`、`AccountConfig/AccountOverride`、`BagPoolEntry`、`AutoFollowedAnchor`、`StrategyConfig`、`AppSettings`、`AppConfig`、`AccountRuntime`、`DashboardSummary`、`IpcEvents`、`IpcChannel`。 |
| `electron/main/core/defaults.ts` | 187 | `CONFIG_VERSION = 5`；`defaultStrategy` / `defaultSettings` / `createDefaultConfig()` / `migrateConfig()`（旧配置补齐与强制纠偏）。 |
| `electron/main/core/store.ts` | 215 | `ConfigStore`：`config.json` + `config.bak.json` 双文件**原子写入**（写 `.tmp` → `rename`），`update(mutator)` 触发 `changed` 事件广播；福袋池（`upsertBagPool` / `clearBagPool` / `removeBagPoolRoom`）与自动关注记录（`addFollowedAnchor` / `markAnchorUnfollowed` / `removeFollowedAnchors`）的读写方法。 |
| `electron/main/core/logger.ts` | 102 | 内存环形缓冲 2000 条 + 按天落盘 `dataDir/logs/YYYY-MM-DD.log`（JSONL 追加）；`on('entry')` 广播；`prune(days)` 清理过期日志；`exportTo()` 导出。 |
| `electron/main/core/stats.ts` | ~230 | `StatsCenter`：参与记录（内存 + JSONL）、每账号每日计数（参与数 / 抖币 / 中奖数 / 活跃分钟）、`canParticipate()` 配额裁决、`currentOnlineThreshold()` 昼夜门槛、`inQuietRange()` 安静时段判定、看板汇总 `getSummary()`、CSV 导出。 |
| `electron/main/core/browser.ts` | ~300 | 浏览器会话层：`resolveExecutable()` 探测本机 Chrome/Edge 标准安装路径、`browserAvailable()`、`launchSession(dataDir, accountId, strategy, logger, headless)`（`launchPersistentContext`，`userDataDir = dataDir/profiles/<accountId>`）、`probeLogin()` / `checkLogin()`（`sessionid` / `sessionid_ss` Cookie 判定）、`openLoginPanel()`、`fetchProfile()`（`https://www.douyin.com/user/self` 抓昵称/头像/抖音号）、`accountProfileDir()`。 |
| `electron/main/core/detector.ts` | 1405 | **页面感知层**。全部识别/点击能力集中于此，设计原则：不硬编码哈希化 class，以中文文案为语义锚点。详见第八章。 |
| `electron/main/core/engine.ts` | 1430 | **单账号执行引擎** `AccountWorker`，状态机主循环 + 识别 + 决策 + 参与 + 踩点 + 驻留核对。详见第九章。 |
| `electron/main/core/templateMatch.ts` | ~302 | 福袋图标**视觉模板匹配**：截图 dataURL 回页面 canvas，黑底掩码 + 多尺度灰度 NCC。详见第十章。 |
| `electron/main/core/bagTemplateBuiltin.ts` | ~230 | 内置福袋模板（base64 dataURL），保证默认可用。与 `src/utils/bagTemplateBuiltin.ts` 内容一致（主进程/渲染端各一份）。 |
| `electron/main/core/human.ts` | ~120 | 拟人化工具：`sleep`、`randInt`、`randBetween`、`parseCountdown()`、`parseCoinCost()`、`parseCount()`。 |
| `electron/main/services/accountManager.ts` | ~398 | **账号编排层**：账号 CRUD、扫码登录（强制有头会话，登录成功即关闭、登录态落该账号 profile）、登录态校验、资料刷新、Worker 生命周期 `start/stop/startAll/stopAll`、一键取关（`unfollowAutoFollowed`，带进度回调）。 |
| `electron/preload/index.ts` | 3238B | `contextBridge` 暴露 `window.api`：**method 白名单** + `on()` 的**事件通道白名单**。新增通道必须同步改这里，否则报 "An object could not be cloned." 或事件收不到。 |

> 说明：根目录 `build/`、`out/`、`release/`、`release-new/`、`node_modules/`、`temp/`、`*.log` 均为构建/自测产物，**不在交付范围**。

### 2.3 `src/`（渲染端）

| 文件 | 职责 |
| --- | --- |
| `src/index.html` | 渲染端 HTML 入口（由 `electron.vite.config.ts` 的 renderer.root 定位）。 |
| `src/main.ts` | Vue 应用引导：挂载 router、Pinia、Naive UI provider。 |
| `src/App.vue` | 根组件，承载 `AppShell` 与全局验证码提醒弹窗。 |
| `src/router/index.ts` | `createWebHashHistory`，六条路由：dashboard / accounts / tasks / bagpool / logs / settings。 |
| `src/theme.ts` | Naive UI `themeOverrides`：跟随 `settings.theme` 与 `settings.accent`。 |
| `src/types.ts` | 渲染端类型镜像（`StrategyConfig`、`AccountRuntime`、`DashboardSummary`、`ParticipationRecord`、`LogEntry` 等）。**与主进程 types.ts 手工保持同步**。 |
| `src/env.d.ts` | `window.api` 的类型声明（主进程与预加载接口的渲染端视图）。 |
| `src/stores/app.ts` | Pinia 单例仓库：配置、运行态、记录、日志的唯一数据源；`init()` 拉取全量并**一次性订阅**所有主进程事件；`plain()` 剥离 Vue 响应式代理后再跨 IPC 传参（关键点，见第十二章）。 |
| `src/styles/tokens.css` | 设计令牌（颜色、间距、圆角、阴影）。 |
| `src/styles/global.css` | 全局基础样式与滚动条。 |
| `src/components/AppShell.vue` | 布局骨架：标题栏 + 侧边栏 + 内容区。 |
| `src/components/AppSidebar.vue` | 左侧导航（六视图）+ 全局运行状态摘要。 |
| `src/components/AppTitleBar.vue` | 自绘标题栏（无边框窗口的最小化/最大化/关闭）。 |
| `src/components/PageHeader.vue` | 页面标题 + 描述 + 右侧操作槽。 |
| `src/components/StatCard.vue` | 看板指标卡。 |
| `src/components/StatusTag.vue` | 账号/任务状态标签（idle/running/resting/paused/verifying/error 配色）。 |
| `src/components/EmptyState.vue` | 空态占位。 |
| `src/views/DashboardView.vue` | 看板页。 |
| `src/views/AccountsView.vue` | 账号管理页。 |
| `src/views/TasksView.vue` | 策略配置 + 运行控制页（**最大单文件，约 28KB，全部策略表单在此**）。 |
| `src/views/BagPoolView.vue` | 福袋池页。 |
| `src/views/LogsView.vue` | 日志页。 |
| `src/views/SettingsView.vue` | 设置页。 |
| `src/utils/format.ts` | 时间/数字/百分比格式化。 |
| `src/utils/bagTemplateBuiltin.ts` | 内置模板（渲染端副本，用于预览与「恢复默认模板」）。 |

### 2.4 `scripts/` 与 `resources/`

| 路径 | 职责 |
| --- | --- |
| `scripts/bump-build.mjs` | 打包前自增 build 号（`1.0.1003` → `1.0.1004`），被 `pack:dir` / `pack:exe` 前置调用。 |
| `scripts/shot-pages.cjs` | 开发期自用：连 CDP `127.0.0.1:9333` 截图页面，不参与运行时。 |
| `resources/icon.ico` / `icon.png` | 应用图标。 |
| `resources/bag-template.png` | 福袋挂件模板源图（真实直播间图标裁切，**不含任何个人信息**），用于生成内置 base64 模板。 |

---

## 三、分层架构与数据流

### 3.1 三层职责

```
┌───────────────── 渲染进程 (src/) ─────────────────┐
│ Vue 3 + Naive UI + Pinia                          │
│ 页面只读 Pinia store，写操作走 window.api.*        │
└───────────────┬───────────────────────────────────┘
                │ contextBridge (electron/preload/index.ts)
                │ 出：method 白名单（invoke）  入：事件白名单（on）
┌───────────────┴───────────────────────────────────┐
│ 主进程 (electron/main/)                            │
│  ipc.ts      通道集中注册 + 事件转发                │
│  services/accountManager.ts  账号与 Worker 生命周期 │
│  core/engine.ts  每账号一个 AccountWorker 状态机     │
│  core/detector.ts  页面感知（DOM/接口）             │
│  core/templateMatch.ts  视觉兜底                    │
│  core/store.ts / stats.ts / logger.ts  持久化与观测  │
└───────────────┬───────────────────────────────────┘
                │ playwright-core launchPersistentContext
┌───────────────┴───────────────────────────────────┐
│ Chromium（每账号独立进程 + 独立 userDataDir profile）│
└───────────────────────────────────────────────────┘
```

### 3.2 启动时序

1. `app.whenReady()` → `electron/main/index.ts` 计算 `dataDir`，`mkdirSync`；
2. `new ConfigStore(dataDir)` 读取/迁移配置（损坏时回退 `config.bak.json`，再回退默认值）；
3. `new Logger(dataDir)`（`logs/` 就绪）、`new StatsCenter(...)`、`new AccountManager(store, logger, stats, dataDir)`；
4. `registerIpc(ctx)` 注册全部 handle 与事件转发；
5. 创建 `BrowserWindow`，渲染端加载后 `store.init()` 依次调用 `config:get`、`stats:get`、`runtime:get`、`records:list`、`logs:list`，然后 `bindEvents()` 一次性订阅事件；
6. 若 `strategy.autoStartEnabled` 为真，启动时对已勾选账号执行 `account:start-all`。

### 3.3 IPC 通道清单（`ipc.ts` 实际注册）

| 分类 | 通道 | 入参 → 返回 |
| --- | --- | --- |
| 配置 | `config:get` | `()` → `{ config, browserReady, dataDir, version }` |
| | `config:save` | `{ settings?, strategy? }` → 合并后的 `AppConfig`（浅合并，未传字段保持原值） |
| | `config:reset` | `()` → 默认 `AppConfig` |
| | `config:export` | `()` → `{ ok, path?, message }`（保存对话框，JSON） |
| | `config:import` | `()` → `{ ok, config?, message }`（打开对话框，走 `migrateConfig`） |
| 账号 | `account:add` | `name` → `AccountConfig` |
| | `account:remove` | `id` → `{ ok }` |
| | `account:update` | `id, patch` → 更新后配置 |
| | `account:login` | `id` → 扫码登录结果（有头会话，成功即关窗） |
| | `account:check-login` | `id` → 登录态布尔/结果 |
| | `account:refresh-profile` | `id` → `{ ok, nickname, avatarUrl, douyinId, message }` |
| | `account:start` / `account:stop` | `id` → 运行结果 |
| | `account:start-all` / `account:stop-all` | `()` → `{ started, skipped }` / `{ ok }` |
| 记录 | `records:list` | `{ accountId?, limit? }` → `ParticipationRecord[]` |
| | `records:export` | `()` → CSV（带 UTF-8 BOM） |
| 日志 | `logs:list` / `logs:clear` / `logs:export` | 列表 / 清内存 / 导出 `.log` |
| 运行态 | `stats:get` / `runtime:get` | 看板汇总 / 全账号运行态数组 |
| 系统 | `app:open-data-dir` / `app:open-external` | 打开数据目录 / 外部链接 |
| 福袋池 | `bagpool:list` / `bagpool:remove` / `bagpool:clear` | 读 / 删单条 / 清空 |
| 关注记录 | `followed:list` / `followed:remove` / `followed:unfollow-all` | 读 / 删记录 / 一键取关（进度事件 `followed:progress`） |

### 3.4 主进程 → 渲染端事件（`IpcEvents`）

| 事件 | 内容 | 生产者 |
| --- | --- | --- |
| `log:append` | `LogEntry` | `Logger.on('entry')` |
| `account:runtime` | `AccountRuntime` | `StatsCenter.on('runtime')` |
| `record:append` | `ParticipationRecord` | `StatsCenter.on('record')` / `AccountManager.on('record')` |
| `stats:update` | `DashboardSummary` | `StatsCenter.on('summary')` / 账号状态变化 |
| `config:changed` | `AppConfig` | `ConfigStore.on('changed')` |
| `verify:required` | `{ accountId, accountName, reason }` | 人机验证熔断 |
| `notify` | `{ level, title, body }` | 系统通知（参与成功/中奖/需人工处理） |
| `followed:progress` | 取关进度 | `account:unfollow-all` 过程中 |

**数据流要点**：配置是「单一真相」——渲染端任何改动都走 `config:save` → `ConfigStore.update()` → 落盘 → `changed` 事件回推 → 渲染端 store 与引擎内 `this.strategy` 同步刷新。引擎侧通过 `store.get().strategy` 或构造时注入的 strategy 读取，`ConfigStore` 变更后自动生效，无需重启 Worker。

---

## 四、四大界面功能说明

> 源码实为六个视图（`src/router/index.ts`）。其中**看板、账号、任务、福袋池**为四大核心界面，日志与设置为辅助界面，一并说明。

### 4.1 看板 Dashboard（`DashboardView.vue`）

- 顶部指标卡：今日参与数、今日消耗抖币、今日中奖数、总访问房间数、成功率、被验证拦截次数（来自 `DashboardSummary`）；
- 账号运行态矩阵：每个账号的状态标签、当前房间、当前阶段文案、今日参与/抖币/中奖、已预约房间数、下次休息时间；
- 最近参与记录表（时间、账号、主播、奖品、条件类型、结果、原因），实时通过 `record:append` 追加；
- 全局「全部启动 / 全部停止」入口。

### 4.2 账号 Accounts（`AccountsView.vue`）

- 账号增删（备注名）；
- **扫码登录**：点击后开有头（headed）会话弹出抖音扫码页，登录成功后自动关闭窗口，登录态写入该账号 profile 目录；
- 登录态校验（`account:check-login`）与资料刷新（昵称 / 头像 / 抖音号回填）；
- 单账号启动 / 停止；
- **单账号策略覆盖**（`AccountOverride`）：`minOnlineDay`、`minOnlineNight`、`dailyParticipateLimit`、`dailyCoinBudget`、`allowFansClub`、`allowComment`、`allowFollow`；留空即继承全局。注意：貔貅模式下的「粉丝团/钻石/超级福袋关闭」不接受账号级覆盖放宽。

### 4.3 任务 Tasks（`TasksView.vue`，策略配置 + 运行控制）

- **全部 `StrategyConfig` 表单**：房间来源（关注/推荐）、福袋池开关与容量、条件开关、抖币预算、参与频率上限、奖品关键词黑白名单、主播/房间黑名单、时间窗口、拟人化延迟、安静时段、计划休息、每日活跃上限、浏览器通道与 UA、福袋图标模板（上传/预览/恢复内置）与匹配阈值；
- 表单改动即 `config:save`，无需点保存按钮以外的额外确认流程（实际交互以组件内实现为准：部分字段失焦提交、部分按钮提交）；
- 运行控制：全部启动 / 全部停止、当前引擎状态摘要。

### 4.4 福袋池 BagPool（`BagPoolView.vue`）

- 展示历史**确实出过福袋**的房间（房间号、标题、主播、最近奖品与条件、命中次数、最近命中时间、最近剩余秒数）；
- 支持删除单条 / 清空；
- 作用：随机扫推荐页命中率极低（实测 10 个房间 1~2 个有福袋），回访历史命中房间可显著提升单位时间参与次数。池容量与过期天数由 `bagPoolLimit`、`bagPoolExpireDays` 控制。

### 4.5 日志 Logs（`LogsView.vue`）

- 实时日志流（`log:append`，前端保留最近 2000 条）；
- 级别过滤（debug / info / warn / error）、关键字过滤、按账号过滤；
- 清空内存缓冲、导出 `.log` 文件。

### 4.6 设置 Settings（`SettingsView.vue`）

- 数据目录展示与一键打开、版本号展示；
- 日志保留天数、关闭窗口最小化到托盘、参与成功/中奖系统通知、启动自动检查更新（本地版仅提示）、表格密度；
- 主题（light / dark / auto）与主色调；
- 配置导入 / 导出 / 恢复默认。

---

## 五、StrategyConfig 全部配置字段（分组 + 默认值 + 作用）

> 定义于 `electron/main/core/types.ts`，默认值取自 `electron/main/core/defaults.ts#defaultStrategy`，共 **46 个字段**，分 9 组。
> 「默认值」为该版本源码默认；已有配置文件经 `migrateConfig()` 会被强制纠偏（见 5.10）。

### 5.1 房间来源与福袋池

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `roomSource` | `'recommend' \| 'follow'` | `'recommend'` | 候选房间来源：推荐页扫描，或首页「关注」tab。`follow` 模式由 `switchToFollowTab()` 先切 tab。 |
| `bagPoolFirst` | boolean | `true` | 是否优先检测福袋池房间（`pickFromBagPool()`）。 |
| `bagPoolLimit` | number | `60` | 福袋池最大条目数。`store.upsertBagPool()` 内二次夹紧到 `[10, 500]`；`pickFromBagPool()` 取 `[3, 15]` 条随机回访。 |
| `bagPoolExpireDays` | number | `3` | 池条目过期天数，超期不再优先回访。 |

### 5.2 貔貅模式与成本硬闸

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `frugalMode` | boolean | `true` | **貔貅模式（只进不出）**：任何需花钻/抖币的福袋（钻石、粉丝团、超级、文案含「钻/抖币/粉丝团/充值/支付/钱包」）一律拒绝；只参与关注型与评论型免费福袋；该判定置于 `decide()` **最前面**，账号覆盖与预算开关都无法放宽。 |
| `allowComment` | boolean | `true` | 允许评论型（含评论口令）福袋。貔貅模式下这是主要参与目标。 |
| `allowFollow` | boolean | `true` | 允许「关注主播」条件（含 comment_follow 组合条件）。 |
| `allowFansClub` | boolean | `false` | 允许粉丝团福袋（1 钻/次）。貔貅模式下强制 `false`，不接受账号级覆盖。 |
| `allowDiamond` | boolean | `false` | 允许钻石福袋。貔貅模式下强制 `false`。 |
| `allowSuper` | boolean | `false` | 允许超级福袋（可能需 App 端参与，通常跳过）。貔貅模式下强制 `false`。 |
| `maxCoinPerBag` | number | `0` | 单次最高可接受抖币消耗。`0` = 一分不花；`decide()` 用 `coinCost > maxCoinPerBag` 拦截。 |
| `dailyCoinBudget` | number | `0` | 每日抖币预算，交由 `StatsCenter.canParticipate()` 裁决。 |

### 5.3 频率与内容筛选

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `dailyParticipateLimit` | number | `120` | 每账号每日参与上限，`0` 表示不限。 |
| `prizeAllowKeywords` | string[] | `[]` | 奖品白名单，非空时奖品必须命中其一才参与。 |
| `prizeBlockKeywords` | string[] | `['优惠券','体验卡','流量包','会员日']` | 奖品黑名单，命中直接跳过。 |
| `anchorBlockList` | string[] | `[]` | 主播黑名单（子串匹配，用于候选房间与福袋池回访过滤）。 |
| `roomBlockList` | string[] | `[]` | 直播间 ID 黑名单。 |
| `minPrizeValue` | number | `0` | 奖品最低价值（元），`0` 不限（当前版本仅作配置位，判定主路径未强依赖）。 |

### 5.4 时间窗口与驻留

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `joinWindowMinSec` | number | `20` | 参与动作执行窗口下界：剩余秒数 ≥ 该值才动手。 |
| `joinWindowMaxSec` | number | `40` | 参与窗口上界：剩余秒数 ≤ 该值才动手（更远期的福袋登记为踩点任务）。 |
| `minRemainSec` | number | `20` | 低于该剩余秒数视为来不及，直接跳过。 |
| `maxRemainSec` | number | `900` | 高于该剩余秒数视为太久，放弃跟踪（避免堆积远期任务）。 |
| `drawBackSec` | number | `12` | 开奖前多少秒回到房间等结果。 |
| `perRoomMaxStayMs` | number | `90000` | 单房间最长停留（毫秒），防止在无福袋房间空耗。 |
| `stayTillDraw` | boolean | `true` | 参与成功后是否留在房间直到开奖并核对（抖音存在「参与后离开即失效」机制）。 |
| `stayDrawMaxSec` | number | `120` | 驻留核对最长等待秒数，防直播端异常死等。 |

### 5.5 视觉模板兜底

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `bagTemplateDataUrl` | string | `''` | 福袋图标模板（`data:image/...;base64,...`）。**空字符串表示使用内置模板**（`bagTemplateBuiltin.ts`）。填入则覆盖内置值，用于适配不同福袋样式。 |
| `bagTemplateThreshold` | number | `0.72` | NCC 命中阈值，合法区间 `[0.5, 0.98]`，越高越严格。离线自测参考：同图 1.0、缩放后 0.996、异样式 0.55。 |

### 5.6 候选房间与在线门槛

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `maxCandidates` | number | `40` | 单轮采集候选房间数上限。 |
| `minOnlineDay` | number | `3000` | 白天在线人数门槛。 |
| `minOnlineNight` | number | `10000` | 晚间在线人数门槛（人多的房间福袋概率更高）。 |
| `nightStartHour` | number | `19` | 晚间时段起点（含）。 |
| `nightEndHour` | number | `24` | 晚间时段终点（不含）。 |

### 5.7 拟人化与节奏

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `humanDelayMin` | number | `600` | 操作随机延迟下界（毫秒）。 |
| `humanDelayMax` | number | `1600` | 操作随机延迟上界（毫秒）。 |
| `afterJoinWaitMin` | number | `2000` | 参与成功后随机等待下界（毫秒）。 |
| `afterJoinWaitMax` | number | `5000` | 参与成功后随机等待上界（毫秒）。 |
| `quietRanges` | `{startHour,endHour}[]` | `[{ startHour: 2, endHour: 7 }]` | 不参与时段（避开凌晨高风控时段），由 `StatsCenter.inQuietRange()` 判定，命中则 5 分钟后复查。 |

### 5.8 休息与活跃上限

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `runMinutes` | number | `30` | 连续运行多少分钟进入计划休息。`0` 关闭。 |
| `restMinutes` | number | `12` | 计划休息时长（分钟）。 |
| `dailyActiveLimitMin` | number | `460` | 每日最长活跃分钟数，`0` 不限；达到后当天不再进房。 |

### 5.9 运行方式与浏览器

| 字段 | 类型 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `autoStartEnabled` | boolean | `false` | 应用启动时自动启动已勾选账号。 |
| `loginHeaded` | boolean | `true` | 扫码登录使用有头浏览器。**必须为 true**：headless 下抖音二维码会被判过期。 |
| `backgroundMode` | boolean | `true` | 运行期使用隐藏窗口（后台）模式。 |
| `browserChannel` | `'chromium' \| 'chrome' \| 'msedge'` | `'chromium'` | 内核选择：Playwright 自带 Chromium / 本机 Chrome / 本机 Edge。`chromium` 需已安装 Playwright 浏览器；`chrome`/`msedge` 走 `resolveExecutable()` 探测标准路径。 |
| `userAgent` | string | `''` | 自定义 UA，空表示使用默认。 |

### 5.10 `migrateConfig()` 的强制纠偏（改字段必读）

- `maxRemainSec < 300` → 强制回到默认 `900`（历史默认 180s 导致福袋全被「等待过久」跳过）；
- `frugalMode` 缺失 → 置 `true`；若为 `true`，强制 `allowFansClub / allowDiamond / allowSuper = false`，`maxCoinPerBag = dailyCoinBudget = 0`；
- `joinWindowMinSec` 非正数 → 默认值；`joinWindowMaxSec <= joinWindowMinSec` → 默认值；`minRemainSec < joinWindowMinSec` → 抬到 `joinWindowMinSec`；
- `stayTillDraw` 非布尔 → `true`；`stayDrawMaxSec <= 10` → 默认值；
- `bagTemplateDataUrl` 非字符串 → `''`；阈值不在 `[0.5, 0.98]` → 默认 `0.72`；
- `accounts` 每项补 `override: null`、`nickname: ''`、`avatarUrl: ''`、`douyinId: ''`、`loggedIn: false`、`lastLoginCheck: null`、`enabled: true`；
- `bagPool` / `followedAnchors` 缺失 → `[]` 并按字段类型过滤非法项。

> **已修复**：`CONFIG_VERSION` 原为 `4`，但注释里写「v4 → v5：福袋图标模板」，即模板字段加入时未递增版本号。现已将 `CONFIG_VERSION` 更新为 `5`，注释与版本号一致。迁移仍按「字段是否存在」判断，向后兼容不受影响。

---

## 六、扩展配置字段必走的八步链路（踩坑清单）

给策略/配置新增一个字段，**必须一次性走完以下八步**，否则会出现「主进程有值、界面读不到」「事件收不到」「An object could not be cloned.」等问题：

| 步骤 | 文件 | 要做的事 | 漏掉的后果 |
| --- | --- | --- | --- |
| 1 | `electron/main/core/types.ts` | 在 `StrategyConfig`（或 `AppSettings` / `AccountOverride`）加字段并写注释 | 类型报错 / 无法消费 |
| 2 | `electron/main/core/defaults.ts` | 在 `defaultStrategy` 给默认值，并在 `migrateConfig()` 为旧配置补齐（含非法值纠偏） | 老配置文件读到 `undefined`，逻辑走偏或运行期 NaN |
| 3 | `electron/main/core/engine.ts`（或 `detector.ts` / `stats.ts`） | 真正消费该字段的判定逻辑 | 字段只是个摆设 |
| 4 | `electron/main/core/store.ts` | 若需要独立持久化方法（如福袋池 / 关注记录的增删改）在此实现 | 数据无法落盘或被整表覆盖 |
| 5 | `electron/main/ipc.ts` | 若新增独立通道，注册 `ipcMain.handle` | 渲染端调用报 "No handler registered" |
| 6 | `electron/preload/index.ts` | method 加入白名单；事件通道加入 `on()` 的 `allowed` 列表 | 报 "An object could not be cloned." 或事件永远收不到 |
| 7 | `src/types.ts` + `src/env.d.ts` | 同步渲染端类型与 `window.api` 声明 | TS 报错，或运行时静默丢字段 |
| 8 | 对应 Vue 视图（多为 `src/views/TasksView.vue`） | 加表单项并绑定 `saveStrategy()` | 用户无法配置 |

**附加注意**：
- 跨 IPC 传参前必须 `plain()`（`JSON.parse(JSON.stringify())`）剥离 Vue 响应式 Proxy，`contextBridge` 结构化克隆不接受 Proxy；
- `config:save` 是**浅合并**（`{ ...draft.strategy, ...patch.strategy }`），新增**嵌套对象字段**时要么整体传，要么在 store 层自行深合并；
- 若新增字段会改变 Worker 行为，确认 `AccountWorker` 是每次循环 `this.strategy` 还是构造时快照；当前 `engine` 构造时接收 strategy，配置变更后由 `ConfigStore` 的 `changed` 事件 + 账号重启生效，涉及长驻判定时需显式刷新。

---

## 七、detector 文案锚点识别策略

### 7.1 总原则

1. **不硬编码哈希化 class**：抖音前端 class 形如 `LMUtLyr9`、`jIgR_FEZ`，随时改名。稳定锚点是**中文文案**与**结构/位置**。
2. **解析失败返回 `null`，绝不猜测**：由上层跳过并记录原因，宁可漏参与也不误点。
3. **解析结果附原始文案**（`requirementText`、`label`、`texts`），便于事后排障。
4. **点击一律走真实鼠标事件**：合成 `click` 在抖音自绘按钮上常不触发业务逻辑；`mouseClickButton()` 先 `mouse.move` 两段式移动到目标中心，再 `mouse.click`。

### 7.2 福袋挂件定位：三级降级（`findBagWidgets`）

实测（2026-11-11，真实有福袋的直播间）结构：

```
#ShortTouchLayout
  div.ShortTouchContainer
    div.jIgR_FEZ
      div.__biz > div.redpacket        ← 红包挂件（必须排除）
      div.__biz > div.LMUtLyr9 > div > img + div 「00:31」  ← 福袋挂件（图标 + mm:ss）
      div.__biz > div（空占位）
```

**关键事实：福袋挂件内部几乎没有「福袋」两个汉字**——图标是 base64 图片 + 倒计时数字。因此旧版「按福袋文案找入口」在有福袋的房间里也必然找不到，这就是「全部房间都没福袋」的根因。重写后策略：

| 级别 | 规则 | source 标记 |
| --- | --- | --- |
| ① 倒计时容器 | 在 `#ShortTouchLayout`（退化到 `.ShortTouchContainer`）范围内，找文本严格匹配 `^\d{1,2}:\d{2}$` 的元素，向上最多 4 层找尺寸落在 `30~190px` 的容器 | `countdown` |
| ② 结构兜底 | 作用域内小尺寸（`30~190px`）、含 `<img>`、`innerText` 长度 ≤8、非红包祖先 的 `div` | `widget` |
| ③ 文案兜底 | 全页含「福袋」、长度 ≤20 的可见小元素，**排除聊天区**（`#chatroom` / class 含 chatroom，向上 8 层判定），最多 6 个 | `text` |

公共过滤：尺寸 `26~220px`、`visibility/display/opacity` 不可见剔除、按中心点去重；`inRedpacket()` 向上 6 层判定 class 含 `redpacket` 一律排除（点错会打开红包面板）。

### 7.3 弹层与结果解析

| 函数 | 作用 | 锚点 |
| --- | --- | --- |
| `readBagPanel()` | 读福袋弹层原始结构化数据 | 弹层容器取「含『福袋』且含『距开奖/参与/开奖/倒计时』、宽 ≥180、高 ≥70」的最小面积容器 |
| `readToast()` | 读操作回执 toast | 短生命周期文本节点 |
| `parseDrawAt()` | 解析「距开奖 xx:xx」/「xx 分 xx 秒后开奖」→ `drawAt` 与 `remainSec` | 正则 + `parseCountdown()` |
| `parsePrize()` | 解析奖品名 | 弹层奖品区块文案 |
| `classifyRequirement()` | 条件分类 | 文案正则 + 按钮文案 → `comment / comment_follow / fans_club / diamond / super / unknown` |
| `parseLotteryInfo()` | **接口主通道**：`lottery_info` 响应 → `LuckyBagSnapshot` | 字段直取（`prize_info.name`、`draw_time - current_time` / `count_down`、`conditions[].description`、`status`） |
| `buildSnapshot()` | DOM 通道兜底组装快照 | `readBagPanel()` 结果 |
| `clickJoinPrimary()` | 点「参与」主按钮 | 见 7.4 |
| `clickFollowInPanel()` | 弹层内点「关注」 | **优先弹层内**，全局兜底时排除顶部导航区与「关注列表/已关注」 |
| `clickFansClub()` | 点亮/加入粉丝团 | 文案「粉丝团/加入粉丝团/点亮」 |
| `sendComment()` | 发送评论/口令 | 逐个候选选择器试 + 可见尺寸校验 + `fill` / 键盘输入双兜底 |
| `unfollowOnProfile()` | 主播主页取关 | 文案「已关注/互相关注」→ 确认「取消关注」 |
| `readAnchorProfile()` | 读主播昵称与主页链接 | 房间头部主播信息区 |

### 7.4 `clickJoinPrimary` 的四重改进（旧实现失败率根因）

| 问题 | 旧实现 | 现实现 |
| --- | --- | --- |
| 误命中纯文本标签 | `textContent.includes('参与')` + 取面积最小 → 命中「参与条件」（比按钮小） | ① 只在可点击元素内找（`BUTTON` / `A` / `role=button` / `cursor:pointer` / class 含 btn） |
| 命中弱文案 | 无优先级 | ② 正向文案**按优先级打分**：`一键发评论参与福袋` > `一键.*参与` > `立即参与` > `参与抽奖` > `立即抽奖` > `确认参与` > `参与福袋` > `去参与` > `立即领取` > `立即参与抽奖` > `参与` |
| 点错按钮 | 无排除 | ③ **负向文案一票否决**：`参与条件 / 参与人数 / 参与方式 / 参与记录 / 活动规则 / 已参与 / 已开奖 / 已结束 / 取消 / 规则 / 查看 / 详情` |
| 弹层已关闭 | 全页找 | ④ **优先弹层内部**（最小面积合格容器），其次整页 |

### 7.5 落点安全校验（防误点付费）

- `verifyClickTarget(page, x, y, keywords)`：点击前读取坐标处元素栈，**落点文案必须与目标关键词一致**，页面重排导致的漂移直接放弃；
- `verifyNoMoneyTarget(page, x, y)`：用于**无文案锚点的坐标点击**（福袋图标）。读取坐标处前 6 层元素及其上 2 层父级文本，命中礼物/钻石档位文案（`MONEY_RISK_RE`）且不满足 `MONEY_ALLOW_RE`（1 钻粉丝团点亮白名单）即判定危险，禁止点击。

> **事故复盘（源码注释留存）**：2026-11-11 福袋开奖后挂件消失、礼物条上移，原坐标落到「9 钻 棒棒糖」上，每点一次真实送出 9 钻。`verifyNoMoneyTarget` 即为该事故的修复产物。**任何新增坐标点击都必须先过这个闸**。

---

## 八、engine 状态机流程

### 8.1 结构

`AccountWorker`（`electron/main/core/engine.ts`）为**单账号单实例**，由 `AccountManager` 管理生命周期。核心状态：`handle`（浏览器会话）、`loopTimer`、`running / paused / stopping`、`queue`（旧版开奖核对队列）、`pending`（踩点队列 `PendingJoin[]`）、`visitedRooms`、`participatedKeys`、`restUntil`、`activeSinceRest`、`lastLottery`（接口 `lottery_info` 缓存）、`enterAt`（进房时刻，用于过滤非本房间的接口数据）。

对外状态（`AccountStatus`）：`idle → starting → running → resting / paused / verifying / stopping / error`。

### 8.2 主循环 `loop()`（每轮只做一件事，异常不整体退出）

| 顺序 | 判定 | 动作 | 失败/命中 |
| --- | --- | --- | --- |
| 0 | 分钟计数 | `stats.tickActiveMinute()`，`activeSinceRest += 1` | — |
| 1 | `inQuietRange(strategy)` | 置 `resting`，等待 5 分钟后复查 | 安静时段不动作 |
| 2 | `activeSinceRest >= runMinutes` | 置 `resting`，睡 `restMinutes`，重置计数 | 计划休息 |
| 3 | `daily.activeMin >= dailyActiveLimitMin` | 置 `resting`，10 分钟后再看 | 今日活跃上限 |
| 4 | `paused` | 3 秒后重试 | 人工暂停 |
| 5 | 踩点队列中 `joinAt` 已到 | `prunePending()` 先丢过期，取最早一条 `runPendingJoin(job)`，1.2 秒后继续 | **踩点最高优先** |
| 5.5 | 最近踩点即将到点（≤ `PENDING_GUARD_MS`） | 不进新房，原地短等 0.6~2.5 秒 | 防止在别房间跑 20s+ 识别错过窗口 |
| 6 | `queue` 中 `backAt` 已到 | `visitRoomForDraw(item)` 回房核对开奖 | 旧流程兼容 |
| 7 | 采集候选 | `pickNextRoom()` → `visitRoom(next)`，随后 1.5~3.5 秒随机间隔 | 无候选则 20~40 秒后重采 |
| 8 | 捕获异常 | 记录 `lastError`，置「异常，正在重试」，8 秒后继续 | 单轮失败不退出 Worker |

### 8.3 `visitRoom(room)` 子流程

1. `goto https://live.douyin.com/<roomId>`，**进房前清空 `lastLottery`**（关键：`lottery_info` 在页面加载阶段一次性请求，若在 `identifyBag` 内清空，接口通道将永远无数据）；
2. 置 `enterAt`，绑定 `lottery_info` 响应监听（`bindLotteryTap`，只绑定一次）；
3. `readRoomMeta()` 读房间标题/主播/在线人数，做黑名单与在线门槛复核；
4. `identifyBag(page, room)` → 见 8.4；
5. 有快照 → `decide()` → 通过则 `executeJoin()`；否则记录跳过原因；
6. 未到参与窗口但可跟踪 → `enqueuePending()` 登记踩点；
7. `stayTillDraw` 且有记录 → `stayUntilDraw()` 驻留核对。

### 8.4 `identifyBag()`：双通道 + 时序设计

- **接口通道（主）**：监听页面 `lottery_info` 接口响应，取 `lastLottery`（需 `at >= enterAt`，避免拿到上个房间的数据）；
- **页面通道（辅）**：`findBagWidgets()` 找挂件；找到则 `openBagPanel()` 点击打开弹层（多点位 + 落点校验），读 `readBagPanel()`；
- 只有拿到快照才算「发现福袋」；只有弹层真的 `opened` 才允许执行参与动作；
- 轮询上限 26 秒，退出条件经过实测校准：

| 情形 | 提前退出阈值 | 原因 |
| --- | --- | --- |
| 接口 + 挂件都到手 | 立即退出 | 信息齐备 |
| 只有挂件、无接口 | 6s | 挂件已确认有福袋，接口缺失不影响读弹层 |
| 接口与挂件都没有 | 12s | 接口 3~5s 内必发；挂件 12~15s 才渲染，12s 双无基本可判无福袋 |
| 只有接口、挂件未渲染 | 继续等到 22s（上限 26s） | 挂件异步延迟渲染，过早收工会误判「挂件未渲染无法参与」 |

> 接口有数据但挂件未出现时，会轻微移动鼠标（随机坐标）**推动挂件动画渲染**，这是实测有效的技巧。

### 8.5 `decide()`：决策链（顺序即优先级）

1. **貔貅硬闸**：`frugalMode` 且（`coinCost > 0` 或条件为 diamond/fans_club/super 或条件文案含钻/抖币/粉丝团/充值/支付/钱包）→ 拒绝；非免费也拒绝（只放行 comment / comment_follow / unknown）；
2. 条件开关：`allowDiamond` / `allowSuper` / `allowFansClub`（貔貅下强制关）/ `allowFollow` / `allowComment`；组合条件里的口令同样受 `allowComment` 约束；
3. `requirement === 'unknown'` 且文案含「钻/抖币/粉丝团/APP」→ 谨慎跳过；
4. 单次抖币上限 `coinCost > maxCoinPerBag` → 拒绝；
5. 时间窗口：`remainSec < minRemainSec`（来不及）/ `> maxRemainSec`（等太久）→ 拒绝；
6. 奖品黑名单命中 → 拒绝；白名单非空且未命中 → 拒绝；
7. `participatedKeys` 去重（同账号同福袋不重复参与）；
8. `StatsCenter.canParticipate()` 频率与预算裁决；
9. 在线人数门槛（`currentOnlineThreshold()` 昼夜切换；页面不展示则不作硬条件）。

### 8.6 `executeJoin()`：参与动作序列

1. `ensurePanelOpen()` 确保弹层处于打开状态（前置动作常把弹层顶掉）；
2. 按条件执行前置动作：`sendComment()`（口令评论）→ `clickFollowInPanel()`（关注）→ `clickFansClub()`（粉丝团，貔貅模式不会走到）；
3. 每次前置动作后**重新 `ensurePanelOpen()`**，否则主按钮点不到；
4. `clickJoinPrimary()` 点主按钮（真实鼠标 + 落点校验），失败可重试一轮；
5. `waitJoinReceipt()` 轮询约 10 次（同时看 toast 与弹层按钮态）确认结果：`success` / `submitted` / `failed`；
6. `record()` 写入 `ParticipationRecord`；关注成功则 `addFollowedAnchor()` 记入一键取关清单；命中福袋则 `upsertBagPool()` 写入福袋池；
7. 命中人机验证 → `onRiskDetected()`：置 `verifying`，`result = verify_blocked`，**暂停并请求人工介入，禁止自动重试绕过**。

### 8.7 踩点机制（`planJoin` / `enqueuePending` / `runPendingJoin`）

- `planJoin()` 判定 `join / queue / skip` 并算出 `joinAt`（= `drawAt - joinWindowMaxSec` 一侧的安全点）；
- `enqueuePending()` 同房间同福袋不重复登记；
- `prunePending()` 丢弃已开奖、或剩余不足 `joinWindowMinSec` 的任务；
- `runPendingJoin()` 回房后用 `identifyBagFast()`（接口优先，最多约 6 秒）快速确认，再走 `executeJoin`，随后 `stayUntilDraw()`。

### 8.8 驻留与开奖核对

`stayUntilDraw()`：轮询读取开奖结果直至 `drawAt + stayDrawMaxSec` 上限；`visitRoomForDraw()` 为旧队列流程的到点返房核对。开奖结果写入 `ParticipationRecord.drawResult`（`pending / win / lose / unknown`），中奖触发 `win` 事件 → 系统通知。

---

## 九、templateMatch 视觉兜底原理

### 9.1 为什么需要

短触区挂件是**纯图标 + mm:ss 数字**，没有「福袋」文案锚点；同一区域还并存红包、任务、礼物入口。DOM 结构与位置只能「猜」，误判会导致点错面板甚至误触礼物。视觉模板匹配提供第三条独立证据：**形状像不像福袋**。

### 9.2 实现路径（无原生依赖）

1. **Playwright 截图**：`page.screenshot()` → `dataURL`（`captureShot()`），不落地文件；
2. **回注页面**：把模板 dataURL 与截图 dataURL 一并传回页面上下文；
3. **canvas 解码**：页面内 `createImageBitmap` / `Image` + `canvas.drawImage` 得到 `ImageData`，**像素运算全在渲染进程的浏览器侧完成**（不引入 `sharp` / `opencv4nodejs`）；
4. **黑底掩码**：抖音福袋图标多为深色底，先按亮度阈值把「近似黑」像素标为掩码，避免背景色干扰 NCC；
5. **多尺度灰度 NCC**：对候选图标区域按若干缩放比例（含 1.0、约 0.9~1.1 附近）做归一化互相关；只保留有效掩码像素参与计算；
6. **取最大得分** 与 `bagTemplateThreshold`（默认 `0.72`）比较，达标才认为是福袋挂件，`source = 'template'`。

### 9.3 调用位置与安全约束（必须遵守）

- 仅在 `matchTemplateEntry()` 中被调用，即 **DOM 与接口锚点全部落空时**才启用；
- 兜底命中后**仍必须**走 `openBagPanel()` 的正常校验（弹层文案 + 落点校验），不得直接点「参与」；
- 若为坐标点击，必须叠加 `verifyNoMoneyTarget()`（见 7.5）；
- 阈值调低会显著提高误判率，不建议低于 `0.6`；更换模板后应用新模板在真实房间离线比对一次（同图应接近 1.0）。

### 9.4 离线自测参考值

| 样本 | 得分 |
| --- | --- |
| 同图 | 1.000 |
| 缩放后 | 0.996 |
| 异样样式（非福袋图标） | 0.550 |

---

## 十、登录态与 profile 管理

### 10.1 目录结构（运行时，不随源码交付）

```
%APPDATA%\douyin-luckybag-studio\data\
├── config.json          # 全量配置（含账号昵称、抖音号、福袋池、关注记录）
├── config.bak.json      # 上一次写入的备份（原子写入前复制）
├── logs\
│   └── YYYY-MM-DD.log   # JSONL，逐行 LogEntry
└── profiles\
    └── <accountId>\     # 每账号一个 Chromium userDataDir，登录态 Cookie 全在这里
```

`dataDir` 由 `electron/main/index.ts` 固定为 `path.join(app.getPath('userData'), 'data')`。

### 10.2 会话模型

- **单账号 = 单 BrowserContext + 独立 userDataDir + 独立 Chromium 进程**。多账号共享同一浏览器进程不可行（profile 目录锁冲突），因此每账号独立进程；
- `launchSession(dataDir, accountId, strategy, logger, headless)` 内部 `chromium.launchPersistentContext(path.join(dataDir, 'profiles', accountId), {...})`；
- `browserChannel` 决定 executablePath：`chromium` 用 Playwright 自带；`chrome` / `msedge` 由 `resolveExecutable()` 探测 `Program Files` 标准安装路径；
- `backgroundMode = true` 时运行期使用隐藏窗口，降低干扰。

### 10.3 登录判定与资料回填

- 判定登录：`douyin.com` 域下存在 `sessionid` 或 `sessionid_ss` Cookie（长度 ≥ 10）——`probeLogin()` / `checkLogin()`；
- 扫码登录（`account:login`）：**强制有头会话**（`loginHeaded = true`），弹出抖音扫码页，检测到登录成功后关闭该会话，Cookie 自然落在该账号 profile；
- 资料回填（`fetchProfile()`）：访问 `https://www.douyin.com/user/self`，抓昵称、头像 URL、抖音号，由 `applyProfile()` 写回 `AccountConfig`；
- 一键取关（`account:unfollow-all`）：读 `followedAnchors` 中该账号下未取关记录，逐个 `page.goto(profileUrl)` → `unfollowOnProfile()`，通过 `followed:progress` 回传进度，成功后 `markAnchorUnfollowed()`。

### 10.4 交接注意

- **profile 目录 = 登录态**，等同账号凭据。本次交付**不包含**任何 profile；
- 迁移机器时不要把自己的 `profiles/` 复制给他人；
- 接手方首次启动即为空配置，需自行扫码登录。

---

## 十一、构建与打包命令

```bash
# 依赖安装（内网环境需配置 electron / electron-builder 二进制下载镜像）
npm install

# 开发（electron-vite dev，主进程热重启 + 渲染端 HMR）
npm run dev

# 预览已构建产物
npm start

# 类型检查（node + web）
npm run typecheck          # = typecheck:node && typecheck:web
npm run typecheck:node     # tsc --noEmit -p tsconfig.node.json
npm run typecheck:web      # vue-tsc --noEmit -p tsconfig.web.json

# 构建（输出到 out/）
npm run build              # electron-vite build

# 打包目录版（便于本地调试安装包内容）
npm run pack:dir           # bump-build → build → electron-builder --dir --win --x64

# 打包便携 exe
npm run pack:exe           # bump-build → build → electron-builder --win portable --x64
                           # 产物：release/LuckyBagStudio-<version>-portable.exe
```

打包要点：
- `bump-build.mjs` 会在打包前自增 `package.json` 的 build 号（形如 `1.0.1004` → `1.0.1005`），**提交前留意版本号变更**；
- `asarUnpack: resources/**`：图标与模板图必须解包，运行时按真实文件路径读取；
- `publish: null`：不签名、不自动更新，`checkUpdateOnStart` 仅作界面提示；
- `npmRebuild: false`：无原生模块，跳过 rebuild。

---

## 十二、已知问题与合规风险

### 12.1 已知问题 / 坑（接手必读）

| # | 问题 | 说明与规避 |
| --- | --- | --- |
| 1 | **真实账号会被真实扣费** | 粉丝团（1 钻/次）、钻石福袋会真实消耗抖币/钻石，历史上发生过误耗事故。自测**必须**用隔离 profile + 测试账号，或只跑到「识别」不点「参与」。 |
| 2 | 扫码登录必须 `loginHeaded = true` | headless 下抖音二维码被判定过期，扫码必失败。 |
| 3 | 抖音前端 class 哈希化 | 改版后**不要改坐标**，优先修文案锚点（第七章）；坐标点击必须叠加 `verifyNoMoneyTarget()`。 |
| 4 | 人机验证熔断 | 命中即 `verify_blocked` 并暂停等人工，**禁止自动重试绕过**——违反平台规则且有封号风险。 |
| 5 | 视觉匹配禁止引入原生依赖 | `sharp` / `opencv4nodejs` 会使打包体积暴涨且安装失败；像素运算保持页面内 canvas。 |
| 6 | 路由必须 hash 模式 | 改 history 模式会导致打包后 `file://` 白屏。 |
| 7 | 渲染端传参必须 `plain()` | 直接传 Vue Proxy 会抛 "An object could not be cloned."。 |
| 8 | `config:save` 是浅合并 | 嵌套对象字段需整体传或自行深合并。 |
| 9 | `identifyBag` 内不能清 `lastLottery` | `lottery_info` 只在进房加载阶段请求一次，清空后接口通道永远无数据，表现为「所有房间都没福袋」。清空动作在 `goto` 之前。 |
| 10 | 挂件异步延迟渲染 | 进房 8s 时容器仍是 0×0，12~15s 才出现 36×36 图标；过早判定「无挂件」会误判。 |
| 11 | ~~`CONFIG_VERSION` 与注释不一致~~（已修复） | `CONFIG_VERSION` 已更新为 `5`，与「v4 → v5」注释一致。迁移按字段存在性判断，向后兼容不受影响。 |
| 12 | ~~`minPrizeValue` 仅作配置位~~（已接入） | 已在 `engine.ts#decide()` 接入：通过 `human.ts#parsePrizeValue()` 从奖品文案解析人民币参考价，仅在能明确读出金额且低于 `minPrizeValue` 时拦截；读不出金额一律放行，避免误伤无金额文案。`minPrizeValue=0`（默认）时不生效。 |
| 13 | 单实例限制 | 同一 `userDataDir` 不能被两个应用实例同时占用；调试时避免双开。 |
| 14 | `temp/` 曾存放 438MB 自测产物 | 含带登录态的 Chrome profile 与含真实昵称的验证结果，**已排除交付**，且已加入 `.gitignore`。 |

### 12.2 合规与法律风险（重要）

- 本工具为**个人学习研究性质**的自动化脚本集合。抖音《用户服务协议》及直播活动规则通常限制使用自动化工具参与活动、批量注册或操作账号；
- **禁止**用于批量刷奖、账号农场、绕过平台风控/人机验证、商业代抢等用途；
- 自动化操作存在**账号被限流、封禁**的风险，以及因误点导致的**真实资金损失**风险（抖币/钻石）；
- 代码内置了保守默认值（貔貅模式、低频、安静时段）与多重落点校验，这些是**安全下限，不得为了短期效果放宽**；
- 接手方需自行评估所在地区的法律法规与平台规则，自行承担使用后果。分发或商用前应做合规评估。

---

## 十三、脱敏处理说明

### 13.1 校验范围与结论

对交付范围内的**全部文本文件**（`electron/**`、`src/**`、`scripts/**`、`docs/**`、根配置与 `resources/` 下的图片资源按二进制排除）做全文检索，关键词与结论：

| 检索项 | 含义 | 命中数 |
| --- | --- | --- |
| 真实用户昵称（2 个汉字） | 上一任使用者的抖音昵称 | 0 |
| 真实账号标识串 | 上一任使用者的账号自定义标识 | 0 |
| 真实账号 ID 串（`acc_` + 8 位十六进制） | 上一任使用者的账号内部 ID | 0 |
| 本机 Windows 用户名 | 上一任使用者的系统账户名 | 0 |
| 本机用户目录绝对路径前缀 | `C:` + 用户目录两级路径 | 0 |
| 中国大陆手机号正则 `1[3-9]\d{9}` | 手机号 | 0 |

> 出于脱敏自律，以上检索关键词的字面量**不在本文中复述**；如需复现校验，按上表含义自行构造等价检索项即可，期望命中数均为 0。

补充说明：
- `douyinId` **仅作为字段名/注释出现**（`AccountConfig.douyinId`、资料回填相关代码），不包含任何真实抖音号取值，属正常；
- 代码中出现的绝对路径仅为 **Chrome / Edge 标准安装路径探测**（`Program Files` 系列），属通用常量，不含个人信息；
- 无硬编码 Cookie / Token / sessionid / 密码；
- `resources/bag-template.png`、`icon.*` 为图标素材，不含可识别个人身份的信息；
- 打包前后各执行一次同口径校验，两次命中均为 0。

### 13.2 运行时数据不在源码内

真实账号数据全部位于 `%APPDATA%\douyin-luckybag-studio\data\`（`config.json`、`logs/`、`profiles/`），**不随源码交付**。交付包为「纯代码 + 默认配置」，接手方首次启动即为空白账号列表。

### 13.3 交付包排除项

`node_modules/`、`out/`、`release/`、`release-new/`、`build/`、`temp/`、`.git/`、所有 `*.log`（含 `build.log`、`pack.log`、`npm-*.log` 等根目录构建日志）。

### 13.4 交付包内容

`electron/`、`src/`、`scripts/`、`resources/`、`docs/`、`package.json`、`package-lock.json`、`tsconfig.json`、`tsconfig.node.json`、`tsconfig.web.json`、`electron-builder.yml`、`electron.vite.config.ts`、`.gitignore`。

压缩包命名：`douyin-luckybag-src-1.0.1004-clean.zip`。

---

## 十四、接手建议（五分钟上手路径）

1. 读本文第三章（分层与数据流）+ 第五章（配置字段），建立心智模型；
2. `npm install` → `npm run typecheck` → `npm run dev`，先只看界面，不要急着登录账号；
3. 读 `detector.ts` 顶部的注释块（每一段都是实测踩坑记录，价值高于代码本身）；
4. 读 `engine.ts` 的 `loop()` → `visitRoom()` → `identifyBag()` → `decide()` → `executeJoin()` 五个函数，即为全部核心逻辑；
5. 手改任何「识别/点击」逻辑前，先确认是否破坏 `verifyClickTarget` / `verifyNoMoneyTarget` 两道安全校验；
6. 新增配置字段，严格按第六章八步链路执行；
7. 首次真机验证使用测试账号 + 隔离 profile，并先只跑到「识别」阶段（不点参与）。

---

**文档维护约定**：修改 `StrategyConfig`、IPC 通道、状态机主流程、识别锚点时，请同步更新本文对应章节；本文件为交接唯一事实来源（源码优先）。
*（内容由AI生成，仅供参考）*
