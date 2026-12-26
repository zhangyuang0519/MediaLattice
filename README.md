# MediaLattice

> 浏览器打开、由自己掌控的媒体与文档归档系统。

MediaLattice 把视频、图片、音频、PDF、Word、Excel 和文本等文件集中上传、分类归档、在线预览、下载原文件并安全删除，通过 root 与子管理员账号控制访问。目标是先在本机跑通一个完整可演示的轻量版本，以后再部署到云服务器。

## 当前状态

- **2026-12-26：工程底座部分完成，MySQL 数据基础、Express 5 应用骨架与前端静态托管已落地。** 已完成 `BASE-01`、`BASE-03`、`BASE-04/05/06/07`，以及 B 阶段 `DB-01`～`DB-15` 与 `DB-GATE`。配置、数据库、应用骨架与静态托管服务端测试共 **41 项通过**；`npm run typecheck`、`npm run build` 通过。生产构建冒烟已验证页面、带哈希资源与 SPA 深链 200，`/api/not-there` 仍为 JSON 404 且带 `no-store`，请求日志含完整 API 路径；分别启动 Express 与 Vite 后，`/api` 代理返回 JSON 404。`npm run db:migrate` 已对真实开发库应用初始迁移并验证重复执行跳过；迁移建立 8 张业务表、`schema_migrations`、约束与索引，具体见 [交接文档.md](./交接文档.md)。
- 后端已有 HTTP 骨架与生产静态托管（`server/src/app.ts`、`server/src/server.ts`、`server/src/static-web.ts`）：只从 `web/dist` 提供静态资源，SPA 深链回退 `index.html`，`/api/*` 未匹配仍为 JSON 404，`data/` 不在静态根内。但当前没有业务路由，启动前尚未连接/检查 MySQL 或创建 `data/`，亦无优雅退出；前端仍是 React 占位页，**下一个任务 `BASE-08`**。认证、上传等业务功能尚未实现，仓库目前**还不是可运行的完整应用**。
- 根 `package.json` 已声明全部目标脚本；目前 `npm install`、`npm run build`、`npm test`（服务端 41 项）、`npm run typecheck`、`npm run db:migrate` 已验证，也已直接运行构建产物并分别启动 Vite/Express 做了 HTTP 冒烟。统一 `npm run dev`（`scripts/dev.mjs` 尚未创建）、`npm start`、`test:e2e`、`reset:root-password` 等仍需等对应模块接入后才能验证。本机便携 MySQL 3307 与唤醒进程说明见 [交接文档.md](./交接文档.md)。
- [需求文档 v0.5](./需求文档-v0.5.md) 是当前产品与技术基线；[开发TODO.md](./开发TODO.md) 是唯一执行清单，已勾选的任务均有验证证据。

## 第一版要做什么

第一版（本轮 P0）必须全部在本地演示版交付：

- **账号与权限**：首次打开设置 root 密码；root 可添加、停用、启用、重置密码、删除子管理员；子管理员能管理文件但不能管理账号。无默认密码、不开放注册，所有管理员共享一个资料库。
- **上传添加**：支持一次选择或拖入多个任意类型文件；所有文件统一走分块上传，默认 5 MiB 一块，单文件默认上限 10 GiB。
- **断点续传**：显示真实进度，支持暂停、继续、取消、失败重试；页面刷新、浏览器重开、网络中断或服务重启后，只要重新选择同一个文件，就能跳过已收到分块继续上传。
- **归档整理**：编辑标题、描述，选择一级归档目录，添加多个标签；支持目录增删改和标签筛选。
- **浏览查找**：单页资料库，按类型（图片、视频、音频、PDF、Word、Excel、文本、其他）、目录、标签浏览，支持搜索、筛选和排序。
- **在线预览**：图片、浏览器可播放的音视频、PDF、DOCX、XLSX/XLS/CSV、常见纯文本在浏览器内只读预览；不支持的格式或编码给出明确提示并允许下载。
- **下载到本地**：一键保存与上传时完全一致的原始文件，保留原始文件名（含中文、空格和特殊字符）。
- **永久删除**：二次确认并明确提示“删除后无法恢复”，确认后同时清理数据库记录与磁盘文件，旧地址立即失效。
- **手机基本适配**：375px 窄屏不横向溢出，可完成登录、浏览、搜索、打开常见格式预览、下载和删除。

### 第一版明确不做

回收站、批量操作（移动/删除/下载/ZIP）、PPT/PPTX 与旧版 `.doc` 在线预览、视频缩略图、网格/列表切换、收藏、操作日志、存储统计、多级目录、秒传、跨用户去重、对象存储、公开分享、评论、在线编辑、转码、OCR、AI 打标、内容审核、版本历史、审批流、移动 App、桌面同步客户端；也不做 Redis、消息队列、ORM、SQLite 或分布式部署。云服务器公网部署、域名、HTTPS、自动备份、监控等属于后续工作，本轮不实施。

完整范围、必须交付的细节与 21 条验收标准以[需求文档](./需求文档-v0.5.md)第 1、2、5、9、11、12 节为准。

## 技术基线

| 方面 | 选型 |
| --- | --- |
| 运行环境 | Node.js 24 LTS + npm；MySQL 8.0+（InnoDB、utf8mb4），默认 `127.0.0.1:3306` |
| 语言 | TypeScript，前后端统一并开启 `strict` |
| 后端 | Express 5，REST API，单个 Node.js 进程 |
| 前端 | React + Vite + TypeScript、React Router、原生 CSS（变量 + 响应式）、lucide-react |
| 数据库访问 | `mysql2` 连接池、参数化 SQL、显式事务；版本化 SQL 迁移；不引入 ORM、不保留 SQLite 回退 |
| 文件存储 | 本地磁盘：`data/uploads/` 存正式文件，`data/chunks/<uploadId>/` 存上传临时分块 |
| 登录会话 | 服务端 `sessions` 表 + HttpOnly Cookie；数据库只存令牌哈希；`crypto.scrypt` 加盐哈希密码；不用 JWT、不把凭据放 localStorage |
| 预览 | 浏览器原生 `<img>`/`<video>`/`<audio>`/内嵌 PDF（支持 HTTP Range）；DOCX 用 docx-preview；Excel/CSV 用 SheetJS（xlsx）；文本按纯文本显示 |
| 测试 | Node.js 内置测试运行器 + Playwright |
| 部署形态 | 开发时 Vite 代理 `/api` 到 Express；演示/生产时 `npm run build` 后由 Express 单进程同时托管页面和接口 |

技术选型依据见[需求文档第 4 节](./需求文档-v0.5.md)。数据库、分块协议、默认值和支持格式等属于已写死的基线，不能随意更换。

## 仓库结构（工程底座已落地，业务实现进行中）

下面是当前约定结构；已落地工程配置、服务端配置层、Express 5 HTTP 骨架（统一错误、基础安全头、请求日志、监听入口）、生产静态托管与 SPA 回退、Vite/React 占位入口与代理配置、数据库连接池/迁移器/事务/错误映射、初始迁移 SQL 与对应测试。认证、上传及前端业务源码仍待实现（详见 [交接文档.md](./交接文档.md)）：

```text
MediaLattice/
├── AGENTS.md                  # [已存在] AI 编程代理协作说明
├── README.md                  # [已存在] 项目总览（本文件）
├── 需求文档-v0.5.md            # [已存在] 产品需求与技术基线，权威来源
├── 开发TODO.md                 # [已存在] 分阶段任务、门禁与验收索引
├── package.json               # [已创建] 根脚本：dev/build/start/test/db:migrate…（部分待接入）
├── .env.example               # [已创建] 配置示例，不含真实密码
├── .gitignore                 # [已创建] 忽略 .env、data/、node_modules、dist、测试产物
├── server/                    # [目录已建] Express + TypeScript
│   ├── sql/                   # [已落地] 版本化 MySQL 迁移 SQL（001_initial_schema.sql）
│   ├── src/
│   │   ├── app.ts             # [已落地] Express 应用：安全头、JSON 体限制、API 404、可选静态托管、统一错误
│   │   ├── server.ts          # [已落地] HTTP 启动入口（传入 web/dist 静态目录）；启动前 DB 检查/优雅退出待 BASE-09/10
│   │   ├── static-web.ts      # [已落地] 只从 web/dist 提供静态文件；SPA 页面导航回退、API 不回退
│   │   ├── db/                # [已落地] MySQL 连接池、迁移器、事务、错误映射
│   │   ├── middleware/        # [部分已落地] 安全头、请求日志、统一错误/JSON 404；认证与角色待补
│   │   ├── routes/            # [目录已建] Express 路由（按业务域拆分）
│   │   ├── services/          # [目录已建] 业务规则、权限、上传状态机等
│   │   ├── storage/           # [目录已建] 本地文件存储、分块与原子落盘
│   │   └── utils/             # [目录已建] 哈希、文件指纹、MIME、文件名与校验工具
│   └── tests/                 # [已落地 41 项] 配置、数据库、应用骨架、静态托管测试；helpers/ 提供独立测试库与临时 DATA_DIR
├── web/                       # [已落地占位页] React + Vite + TypeScript
│   ├── index.html             # [已落地] Vite 页面入口与 #root 挂载点
│   ├── vite.config.ts         # [已落地] React 插件；/api 代理到与 Express 相同的 PORT；构建到 web/dist
│   └── src/
│       ├── main.tsx           # [已落地] React 占位入口
│       ├── App.tsx            # [已落地] 中文占位页
│       ├── api/               # [目录已建] API 客户端与共享类型
│       ├── components/        # [目录已建] 跨功能复用的界面组件
│       ├── features/          # [目录已建] 按业务域组织的界面与交互
│       │   ├── admins/        # [目录已建] 账号管理（仅 root）
│       │   ├── auth/          # [目录已建] root 初始化、登录与会话
│       │   ├── library/       # [目录已建] 资料库浏览、搜索、筛选与归档编辑
│       │   ├── preview/       # [目录已建] 各格式只读预览
│       │   └── uploads/       # [目录已建] 上传队列、进度与断点续传
│       ├── pages/             # [目录已建] 路由级页面
│       └── styles/            # [目录已建] CSS 变量、全局与响应式样式
├── tests/
│   └── e2e/                   # [目录已建] Playwright 浏览器核心流程测试
└── data/                      # [运行时生成，当前未创建，不提交] 只放文件内容
    ├── uploads/               # 已完成的正式文件（系统生成存储名）
    └── chunks/                # 分块上传临时文件
```

目录骨架的约定：

- 空目录使用 `.gitkeep` 占位，便于 Git 跟踪目录；写入真实文件后可以删除该目录的 `.gitkeep`。这些占位文件不是源码，也不代表相应功能已实现。
- `server/src/` 下的子目录表示职责边界，`web/src/features/` 按业务域组织；具体文件名、路由名和组件名在实现对应 TODO 任务时确定。`server/src/config.ts`、`server/src/app.ts`、`server/src/server.ts` 等入口文件以后直接放在 `server/src/` 下。
- `server/tests/` 已使用 Node.js 内置测试运行器（当前为配置、数据库、应用骨架与静态托管测试，共 41 项），测试库 `medialattice_test` 单独迁移/清理；`tests/e2e/` 的 Playwright 配置尚未接入。
- `data/` 当前没有创建、也不应纳入版本控制；忽略规则已落地，它将在 `BASE-09` 接入后在服务启动时按 `DATA_DIR` 生成。
- 数据库只存元数据，MySQL 数据目录**不在**仓库的 `data/` 中；原始文件与分块只放在 `DATA_DIR`（默认 `./data`），`uploads/`、`chunks/`、`data/` 绝不作为静态资源暴露。
- 正式文件名与分块路径只由系统生成的 `storage_key`、`uploadId`、整数索引组成，原始文件名只作为元数据，绝不参与磁盘路径拼接。
- 默认只监听 `127.0.0.1:8787`，配置全部来自环境变量或本地 `.env`；`DB_PASSWORD` 必填且不进仓库、不进日志。
- 默认分块 5 MiB（可配置范围 1–16 MiB）、单文件上限 10 GiB、未完成上传会话 7 天无活动过期；完整配置项见[需求文档 4.5 节](./需求文档-v0.5.md)。

## 文档导航与阅读顺序

| 文档 | 作用 |
| --- | --- |
| [AGENTS.md](./AGENTS.md) | 给 AI 编程代理的协作说明：文档优先级、不可违反的约束、工作方式、完成定义 |
| [需求文档-v0.5.md](./需求文档-v0.5.md) | 产品定位、角色权限、技术基线、配置项、数据模型、功能需求（FR-01～FR-09）、分块协议、安全与 21 条验收标准 |
| [开发TODO.md](./开发TODO.md) | 实施路线 M0～M5、A～N 共 14 个阶段的任务清单与 GATE 门禁、验收编号到任务的索引 |

推荐阅读顺序：本 README → 需求文档（至少第 1、3、4、5、9 节）→ 开发 TODO 的“0. 实施顺序与完成定义”→ 当前要做的阶段及其 GATE。

## 开发路线

| 里程碑 | 内容 | 完成后能演示 |
| --- | --- | --- |
| M0 能启动 | 工程底座、配置、MySQL 迁移、错误处理（A、B） | 空壳页面可打开；数据库配置错误明确失败 |
| M1 能登录 | 初始化 root、登录会话、子管理员管理（C、D） | root 初始化、登录、添加和停用子管理员 |
| M2 能归档和找到 | 归档数据、目录标签、资料库查询与页面（E、F） | 浏览、搜索、筛选、排序、编辑归档信息 |
| M3 能上传和续传 | 分块协议、服务端状态机、浏览器上传队列（G、H） | 多文件上传、暂停/继续、刷新和重启后续传 |
| M4 主流程闭环 | 在线预览、下载到本地、永久删除（I、J、K） | 上传 → 预览 → 编辑归档 → 下载 → 删除 |
| M5 验收交付 | 安全收口、清理与恢复、自动化测试、文档、逐条验收（L、M、N） | 按需求第 9 节 21 条验收项完整走通 |

推荐实施顺序：`A → B → C → D → E → F → G → H → I/J/K → L/M → N`。每个阶段末尾的 GATE 全部通过才能进入下一阶段；认证相关安全校验和上传清理不能拖到最后，详见 TODO 第 0 节。

## 脚本与运行方式（基础脚本已声明，完整可用性在实现中）

以下是根 `package.json` 已声明的目标脚本；截至 2026-12-26，已验证 `npm install`、`npm run build`、`npm test`（服务端 41 项）、`npm run typecheck`、`npm run db:migrate`，并直接运行 `server/dist/server.js`、分别启动 Vite 与 Express 做了 HTTP 冒烟；统一 `npm run dev`（`scripts/dev.mjs` 尚未创建）、`npm start`、`test:e2e`、`reset:root-password` 仍需等对应模块接入后才可验证：

| 命令 | 目标用途 |
| --- | --- |
| `npm run dev`（及 `dev:server`、`dev:web`） | 同时或分别启动 Express API 与 Vite 开发服务器（`/api` 由 Vite 代理） |
| `npm run build` | 构建前端和后端 |
| `npm start` | 生产/演示模式：单个 Express 进程同时提供页面与接口 |
| `npm run db:migrate` | 对 MySQL 执行幂等迁移 |
| `npm test` | 服务端/协议自动化测试（Node.js 内置测试运行器） |
| `npm run test:e2e` | Playwright 浏览器端核心流程验收 |
| `npm run reset:root-password` | 服务器本机交互式重置 root 密码的维护命令 |

实现到 M0 后，应在这里与 [开发TODO.md](./开发TODO.md) 的 `DOC-01`～`DOC-03` 一起补全：环境准备、MySQL 建库与最小权限账号示例、`.env` 配置、两种运行模式、手动备份恢复（MySQL 与 `data/` 必须配套）以及使用限制。**当前系统只在本地/受信环境使用，不能直接暴露公网。**

## 参与开发

- 先读 [AGENTS.md](./AGENTS.md) 与[开发TODO.md](./开发TODO.md)；任务以 TODO 编号（如 `BASE-01`、`US-06`）为单位领取和交付，完成并验证后把 `[ ]` 改成 `[x]` 并注明日期或 commit。
- 一次只做一个可独立验证的小任务，先服务端/协议与测试，再做界面；不提前实现 P1 候选功能。
- 不提交 `.env`、真实密码、`data/` 下的用户文件、测试数据库、大体积或版权不明的测试素材。
