# MediaLattice

> 浏览器打开、由自己掌控的媒体与文档归档系统。

MediaLattice 把视频、图片、音频、PDF、Word、Excel 和文本等文件集中上传、分类归档、在线预览、下载原文件并安全删除，通过 root 与子管理员账号控制访问。目标是先在本机跑通一个完整可演示的轻量版本，以后再部署到云服务器。

## 当前状态

### 极简可用版（2026-12-28 已交付）

- **用户当前要的“能用就行”闭环已跑通**：root 或子管理员登录后，可一次选择一个或多个文件直接上传并在资料库看到列表；文本、图片、PDF、DOCX、XLSX/XLS/CSV、音视频、Markdown/JSON 等按浏览器能力或对应库只读预览；不支持的格式和无法解码的文本会明确提示；每个文件可一键下载原始字节；删除需要中文二次确认并永久清除数据库记录和磁盘文件。界面全中文，375px 窄屏可查看列表和预览，不横向溢出。
- **这是极简交付，不是需求 v0.5 的完整验收**：当前为直接整文件上传（受 `MAX_UPLOAD_BYTES` 限制），没有做分块、断点续传、暂停继续、目录标签、管理员页面操作等完整 TODO 内容；上传、预览、下载、删除均需已登录会话，沿用现有 root/子管理员认证。完整 TODO 的任务勾选保持原样，本次不宣称完成完整待办。
- **本机演示**：在项目根目录执行 `npm run build` 后 `npm start`，浏览器打开 `http://127.0.0.1:8787/`。首次使用会进入 root 初始化；已有 root 账号则直接登录。当前本机 8787 上的服务已运行新版本。
- **验证结果**：`npm run typecheck`、`npm run build` 通过；`npm test` 157 项通过；`npm run test:e2e` 对应的官方 Playwright 套件全量 **15 项通过**，其中新增 `tests/e2e/files.spec.ts` 4 项，真实验证文本/图片/Excel/Word/PDF 预览、未知格式提示、原文下载、删除二次确认与磁盘/地址失效、登录保护与 Range、375px 窄屏无横向溢出。

### 完整 TODO 的实施阶段记录（极简交付前，作为历史）

- **2026-12-28：本地开发与演示所需的工程底座、B 阶段与 C 阶段已打通，D 阶段进行中。** 已完成 `BASE-01`～`BASE-10`、`BASE-GATE`，B 阶段 `DB-01`～`DB-15` 与 `DB-GATE`，C 阶段 `AUTH-01`～`AUTH-12` 与 `AUTH-GATE`，以及 D 阶段 `ADM-01` 管理员列表接口、`ADM-02` 添加子管理员接口、`ADM-03` 停用/启用和重置密码接口、`ADM-04` 删除子管理员及数据衔接接口与 `ADM-05` root 不可变保护回归测试、`ADM-06` 管理员页面路由和导航。服务端配置、数据库、应用骨架、静态托管、启动前检查、优雅退出、密码、会话、SEC-01 同源校验、AUTH-03 认证/角色守卫、AUTH-04 初始化状态、AUTH-05 root 首次初始化、AUTH-06 登录/失败限流、AUTH-07 退出/当前用户、AUTH-08 修改自己的密码、AUTH-09 root 密码本机维护命令、ADM-01 管理员列表接口、ADM-02 添加子管理员接口、ADM-03 停用/启用和重置密码接口、ADM-04 删除子管理员及数据衔接接口与 ADM-05 root 不可变保护测试共 **157 项通过**（ADM-01 为 4 项、ADM-02 为 6 项、ADM-03 为 7 项、ADM-04 为 6 项、ADM-05 为 5 项）；官方 Playwright 端到端测试 **11 项通过**（`tests/e2e/auth.spec.ts` 9 项覆盖空库真实浏览器门禁、并发初始化、限流、刷新与服务重启后会话保持、旧会话撤销和 root 本机重置；`tests/e2e/admin-navigation.spec.ts` 2 项覆盖 ADM-06 角色侧栏与 `/admin` 访问边界）；`npm run typecheck`、`npm run build`、`npm run test:e2e` 通过。服务在监听前会校验 `DATA_DIR/uploads` 与 `chunks`、MySQL 连接和迁移完整性；任一步失败都会中文报错并非零退出，不回退 SQLite/内存，失败时不占用端口。收到 SIGINT/SIGTERM 时会停止接收新请求、释放在途请求、停止会话过期清理等后台任务并关闭数据库连接池。`npm run db:migrate` 已对真实开发库应用初始迁移并验证重复执行跳过；迁移建立 8 张业务表、`schema_migrations`、约束与索引。已从无 `.env`、无 `node_modules` 的干净副本按 README 执行 `npm ci` 与 `npm run build`；缺失/错误数据库密码、错误数据库名、MySQL 停止或不可达都会在监听前中文报错并以退出码 1 退出。真实 MySQL 重启后的冷认证问题已修复：本机回环非 TLS 连接支持 `caching_sha2_password` 公钥获取，远程仍需 `DB_SSL=true`。C 阶段已完成：AUTH-01 密码哈希与策略（scrypt 独立随机盐、自描述格式、异步校验）与 AUTH-02 数据库会话（令牌只存 SHA-256 摘要、HttpOnly/SameSite=Lax Cookie、7 天绝对过期、节流更新 `last_seen_at`、每小时清理）与 AUTH-03 认证中间件/默认 API 门禁/角色守卫（每次请求重新校验 Cookie 会话与管理员启用状态；未登录统一 401，子管理员访问 `/api/admins` 返回 403，公开白名单仅 `/api/setup/status`、`/api/setup/init`、`/api/auth/login`）与 AUTH-04 初始化状态接口（公开只读 `GET /api/setup/status`，仅返回 `{initialized}`，空库为 false）与 AUTH-05 root 首次初始化（公开 `POST /api/setup/init`：在事务中创建唯一 root 与首个会话，并发只成功一次，会话失败则回滚，重复 409）与 AUTH-06 密码登录（公开 `POST /api/auth/login`：未知用户/错密码/停用账号统一 401，按 IP+用户名在 15 分钟内 5 次失败后 429 并给 `Retry-After`，成功后更新 `last_login_at` 并设置数据库会话 Cookie）与 AUTH-07 退出和当前用户接口（需登录的 `GET /api/auth/me` 只返回最小管理员字段；`POST /api/auth/logout` 删除当前会话并清 Cookie，旧 Cookie 立即 401）与 AUTH-08 修改自己的密码（需登录的 `PATCH /api/auth/password` 校验当前密码与新密码策略，事务内复核后更新 scrypt 哈希并撤销该账号全部会话，成功 204 清 Cookie；并发改密只有一个成功；旧密码、旧会话与旧 Cookie 立即失效）与 AUTH-09 root 密码本机维护命令（`npm run reset:root-password` 仅服务器本机交互/管道输入，二次确认新密码，事务中更新 root 哈希并撤销 root 全部会话；不提供 HTTP 后门）与 AUTH-10 前端认证引导（`web/src/api/client.ts` 统一同源 fetch/错误与任意 401 清状态；`AuthProvider` 串行读取 setup status→`/api/auth/me`，加载完成前不挂受保护内容；`AuthRoutes` 未初始化→`/setup`、已初始化未登录→`/login`、已登录→`/library`，刷新保持、退出与任意 401 回登录；占位资料库显示当前管理员/角色与退出按钮；真实 Playwright 浏览器冒烟 11 项通过且 375px 无横向溢出）与 AUTH-11 初始化和登录界面（`SetupPage`/`LoginPage` 为真实非受控表单，密码/确认密码/可选显示名与用户名/密码，客户端与服务端中文校验、加载中禁用、失败不回填密码，成功后自动进入资料库；`initializeRoot`/`loginAdmin` 接入同源 API 与响应校验；真实 Playwright 浏览器冒烟 14 项通过且 375px 无横向溢出）与 AUTH-12 官方 Playwright 认证测试（`tests/e2e/playwright.config.ts`、`auth-runtime.ts`、`auth.spec.ts`；`npm run test:e2e` 先构建前后端，再使用独立 `medialattice_test` 数据库与临时 `DATA_DIR` 运行 9 项真实浏览器/HTTP 流程；`BASE-02` 的统一脚本随此全部验收）与 D 阶段 ADM-01 管理员列表接口（仅 root 的 `GET /api/admins`：root 在前、其余按 id 升序，返回固定安全字段，最近登录可为空，不返回密码哈希或令牌）与 ADM-02 添加子管理员接口（仅 root 的 `POST /api/admins`：校验用户名、显示名称与初始密码，固定创建启用状态的 subadmin，重名（含大小写碰撞）返回 409，拒绝 role 与额外字段，不返回敏感字段）与 ADM-03 停用/启用和重置密码接口（仅 root 的 `PATCH /api/admins/:id/status` 停用或启用子管理员并撤销其全部会话、`POST /api/admins/:id/reset-password` 重置子管理员密码并撤销旧会话，严格校验字段与目标）与 ADM-04 删除子管理员及数据衔接接口（仅 root 的 `DELETE /api/admins/:id` 在事务中删除子管理员，保留已完成文件与目录及上传人显示名快照并置空 uploader_id，级联清理会话/上传记录并清理分块目录；磁盘清理失败留待启动孤儿清理兜底）与 ADM-05 root 不可变保护回归测试（`server/tests/root-protection.test.ts` 5 项：root 不能被停用、重置或删除且旧会话保持可用，数据库约束与创建接口无法产生第二个 root，子管理员访问所有 `/api/admins*` 均 403 且无副作用）与 ADM-06 管理员页面路由和导航（`web/src/components/AppShell.tsx` 的共享侧栏只对 root 显示“管理员”；`/admin` root 专属占位页；子管理员直达只显示无权限页且不请求管理员数据，未登录会去登录页；`tests/e2e/admin-navigation.spec.ts` 2 项通过）均已完成；另已提前落地 SEC-01 全局写请求同源/Origin 校验（所有写请求在 Cookie/JSON 解析前校验，缺失或跨站 403 且不开放宽松 CORS；Vite 代理保留 Host，开发与生产都通过冒烟）。这些模块已接入 API 门禁，目前业务路由有公开只读 `GET /api/setup/status`、公开 `POST /api/setup/init`、公开 `POST /api/auth/login`，需登录的 `GET /api/auth/me`、`POST /api/auth/logout` 与 `PATCH /api/auth/password`，以及仅 root 的 `GET /api/admins` 管理员列表、`POST /api/admins` 添加子管理员、`PATCH /api/admins/:id/status` 停用/启用、`POST /api/admins/:id/reset-password` 重置密码与 `DELETE /api/admins/:id` 删除子管理员接口；管理员前端列表与账号操作及上传等其余接口尚未实现（ADM-06 已提供 root 专属 `/admin` 导航占位页、按角色显示的侧栏与子管理员无权限页）。具体见 [交接文档.md](./交接文档.md)。
- 两种运行模式已做真实进程冒烟：`npm run dev` 同开 `127.0.0.1:8787` API 与 `127.0.0.1:5173` Vite，Vite 入口页面与经代理的受保护 `/api` 未登录 401 JSON 正常，任一子进程失败时另一个会随之停止；构建后 `npm start` 只开一个 `node dist/server.js` 进程监听 `127.0.0.1:8787`，页面、哈希资源、深链均正常，`/api` 未认证请求按默认门禁返回 401、公开初始化状态接口返回 200 JSON；同源空 `POST /api/setup/init` 会到达路由并返回 400 校验错误，同源空 `POST /api/auth/login` 返回 400 `INVALID_LOGIN_INPUT`、未知用户返回 401 `INVALID_CREDENTIALS`；缺失或跨站 Origin 的写请求仍先 403。同源/Origin 冒烟也通过：经 Vite 代理与生产单服务的同源写请求可到达认证门禁，缺失或跨站 Origin 均先 403 且无 CORS 允许头。两者都会先执行启动前检查；后端优雅退出已接入，业务路由目前有初始化状态、root 首次初始化、登录、当前用户、退出、修改自己的密码、仅 root 的管理员只读列表接口、添加子管理员接口、停用/启用接口、重置密码接口与删除子管理员接口；前端已有认证引导、三角色路由守卫、初始化/登录表单、按角色显示的共享侧栏（仅 root 可见“管理员”）与 root 专属 `/admin` 占位页（ADM-06），资料库仍为中文占位页（资料库业务尚未实现）；管理员前端列表与账号操作、上传等其余业务功能尚未实现，仓库目前**还不是可运行的完整应用**。
- 根 `package.json` 已声明并验证全部目标脚本：`npm install`、`npm run dev`、`npm run build`、`npm start`、`npm test`（服务端 157 项）、`npm run test:e2e`（先构建，再执行官方 Playwright 11 项端到端测试：认证 9 项 + ADM-06 管理员导航 2 项）、`npm run typecheck`、`npm run db:migrate`、`npm run reset:root-password`。`@playwright/test@1.51.1` 作为 `web` devDependency 已接入 `tests/e2e/`；`BASE-02` 与 `BASE-GATE` 均已勾选。本机便携 MySQL 3307 与唤醒进程说明见 [交接文档.md](./交接文档.md)。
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

下面是工程和历史阶段的目录示意，含极简版前的注释，可能与当前实现不完全一致；当前实际新增文件与验证状态以顶部“极简可用版”及 [交接文档.md](./交接文档.md) 第 0 节为准。极简版新增了 `server/src/routes/files.ts`、`server/src/services/files.ts`、`server/src/services/file-classification.ts`、`web/src/api/files.ts`、`web/src/features/preview/FilePreview.tsx` 与 `tests/e2e/files.spec.ts`；管理员前端操作页仍未实现。

```text
MediaLattice/
├── AGENTS.md                  # [已存在] AI 编程代理协作说明
├── README.md                  # [已存在] 项目总览（本文件）
├── 需求文档-v0.5.md            # [已存在] 产品需求与技术基线，权威来源
├── 开发TODO.md                 # [已存在] 分阶段任务、门禁与验收索引
├── package.json               # [已创建] 根脚本：dev/build/start/test/test:e2e/db:migrate…均已验证
├── .env.example               # [已创建] 配置示例，不含真实密码
├── .gitignore                 # [已创建] 忽略 .env、data/、node_modules、dist、测试产物
├── scripts/
│   └── dev.mjs                # [已落地] 同时启动 API 与 Vite，任一子进程失败时清理另一方
├── server/                    # [目录已建] Express + TypeScript
│   ├── sql/                   # [已落地] 版本化 MySQL 迁移 SQL（001_initial_schema.sql）
│   ├── src/
│   │   ├── app.ts             # [已落地] Express 应用：安全头、JSON 体限制、API 404、可选静态托管、统一错误
│   │   ├── server.ts          # [已落地] 启动入口：加载配置、启动检查与监听；失败中文报错、非零退出；接入 SIGINT/SIGTERM 优雅退出
│   │   ├── shutdown.ts        # [已落地] 幂等关闭控制器：在途请求排空/超时强断 → 后台任务停止 → 连接池关闭
│   │   ├── http-server.ts     # [已落地] 创建应用并监听；监听地址格式化与端口失败中文提示
│   │   ├── startup.ts         # [已落地] 启动前按目录 → MySQL → 迁移断言 → 监听顺序检查，失败释放连接
│   │   ├── storage/           # [部分已落地] directories.ts 安全创建 uploads/chunks；正式文件存储与分块待补
│   │   ├── static-web.ts      # [已落地] 只从 web/dist 提供静态文件；SPA 页面导航回退、API 不回退
│   │   ├── db/                # [已落地] MySQL 连接池、迁移器、事务、错误映射
│   │   ├── middleware/        # [部分已落地] 安全头、请求日志、统一错误/JSON 404、全局同源/Origin 校验、认证与角色守卫（AUTH-03）、默认 API 门禁；业务路由待补
│   │   ├── routes/            # [部分已落地] setup.ts（初始化状态与 root 首次初始化）、auth.ts（登录、退出、当前用户与修改自己的密码）、admins.ts（仅 root 的管理员只读列表、添加子管理员、停用/启用与重置密码）与 api.ts（业务路由聚合）；其余路由待补
│   │   ├── services/          # [部分已落地] password.ts、session.ts/session-cookie.ts、setup.ts、login.ts/login-rate-limit.ts、password-change.ts、admin-list.ts、admin-create.ts、admin-management.ts：密码哈希策略、数据库会话、Cookie、初始化、登录限流、当前用户与修改自己的密码、管理员只读列表、子管理员创建、停用/启用与重置密码；其余业务规则与上传状态机待补
│   │   └── utils/             # [目录已建] 哈希、文件指纹、MIME、文件名与校验工具
│   └── tests/                 # [已落地 157 项] 配置、数据库、应用骨架、静态托管、启动前检查、优雅退出、密码哈希、会话与 Cookie、同源/Origin 校验、认证与角色守卫、初始化状态、root 首次初始化、登录/失败限流、退出/当前用户、修改自己的密码、root 密码本机重置、管理员只读列表、添加子管理员、停用/启用与重置密码、删除子管理员及数据衔接、root 不可变保护测试；helpers/ 提供独立测试库与临时 DATA_DIR
├── web/                       # [部分已落地：认证引导、初始化/登录表单与资料库占位页] React + Vite + TypeScript
│   ├── package.json           # [已落地] 依赖与脚本；devDependency @playwright/test@1.51.1（官方 tests/e2e 使用）
│   ├── index.html             # [已落地] Vite 页面入口与 #root 挂载点
│   ├── vite.config.ts         # [已落地] React 插件；/api 代理到与 Express 相同的 PORT 并保留 Host；server.cors:false；构建到 web/dist
│   └── src/
│       ├── main.tsx           # [已落地] React 入口
│       ├── App.tsx            # [已落地] BrowserRouter + AuthProvider + AuthRoutes
│       ├── api/               # [部分已落地] client.ts（同源 fetch/统一错误/401 通知）、auth.ts（setup status/me/logout/initializeRoot/loginAdmin）
│       ├── components/        # [部分已落地] AppShell.tsx：认证头部、按角色显示的侧栏与退出
│       ├── features/          # [目录已建] 按业务域组织的界面与交互
│       │   ├── admins/        # [目录已建] 账号管理（仅 root）
│       │   ├── auth/          # [部分已落地] AuthProvider.tsx、AuthRoutes.tsx：启动引导/401 失效/三角色路由守卫/root 专属 /admin RootGate
│       │   ├── library/       # [目录已建] 资料库浏览、搜索、筛选与归档编辑
│       │   ├── preview/       # [目录已建] 各格式只读预览
│       │   └── uploads/       # [目录已建] 上传队列、进度与断点续传
│       ├── pages/             # [部分已落地] SetupPage/LoginPage 真实初始化和登录表单、LibraryPage 中文占位页、AdminPage root 专属占位页、ForbiddenPage 无权限页
│       └── styles/            # [部分已落地] global.css：认证加载/错误页、资料库头部与 375px 响应式样式
├── tests/
│   └── e2e/                   # [已落地] 官方 Playwright 配置、隔离测试运行时、认证用例 9 项与管理员导航用例 2 项（共 11 项）
└── data/                      # [运行时生成，当前未创建，不提交] 只放文件内容
    ├── uploads/               # 已完成的正式文件（系统生成存储名）
    └── chunks/                # 分块上传临时文件
```

目录骨架的约定：

- 空目录使用 `.gitkeep` 占位，便于 Git 跟踪目录；写入真实文件后可以删除该目录的 `.gitkeep`。这些占位文件不是源码，也不代表相应功能已实现。
- `server/src/` 下的子目录表示职责边界，`web/src/features/` 按业务域组织；具体文件名、路由名和组件名在实现对应 TODO 任务时确定。`server/src/config.ts`、`server/src/app.ts`、`server/src/server.ts` 等入口文件以后直接放在 `server/src/` 下。
- `server/tests/` 已使用 Node.js 内置测试运行器（当前为配置、数据库、应用骨架、静态托管、启动前检查、优雅退出、密码哈希、会话与 Cookie、同源/Origin 校验、认证与角色守卫、初始化状态、root 首次初始化、登录/失败限流、退出/当前用户、修改自己的密码、root 密码本机重置、管理员只读列表、添加子管理员、停用/启用与重置密码、删除子管理员及数据衔接、root 不可变保护测试，共 157 项），测试库 `medialattice_test` 单独迁移/清理。官方端到端测试在 `tests/e2e/`：`playwright.config.ts` 定位 Chromium，`auth-runtime.ts` 独立读取 `.env`、直连隔离的 `medialattice_test` 并启动构建产物，`auth.spec.ts` 9 项覆盖认证门禁，`admin-navigation.spec.ts` 2 项覆盖 ADM-06 仅 root 可见“管理员”入口、未登录跳转、子管理员直达 `/admin` 仅见无权限页且不请求账号数据、服务端 403 与 375px 无横向溢出；`npm run test:e2e` 先构建再运行，全部 11 项通过。AUTH-10/AUTH-11 的 `.runtime` 真浏览器冒烟（11 项、14 项）保留为历史验证证据，不替代官方用例。
- `data/` 不应纳入版本控制；忽略规则已落地。服务成功启动时会在 `DATA_DIR` 下创建 `uploads/` 和 `chunks/`（首次启动前不存在），当前尚未创建任何用户文件。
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

## 本地安装与启动（当前可演示范围）

当前前端已有认证引导、初始化/登录表单、按角色显示的共享侧栏、root 专属 `/admin` 占位页和可用的资料库；资料库支持直接上传、列表、预览、下载和永久删除。管理员账号的操作页面仍沿用占位页。从一份干净源码在 Windows PowerShell 下启动的步骤如下；Linux/macOS 使用相对应的 shell 命令即可。

### 1. 准备环境

- Node.js **24 LTS**（含 npm）、MySQL **8.0+** 和 Git。
- 确认 MySQL 已启动；无需全局安装 TypeScript 或 Vite。

### 2. 安装依赖并创建数据库

在项目根目录执行：

```powershell
npm ci
```

首次使用数据库时，用 MySQL 管理员账号登录（例如 `mysql -u root -p`），创建一个空数据库和只对该库有权限的应用账号。请把 `<强随机密码>` 换成自己的密码：

```sql
CREATE DATABASE IF NOT EXISTS medialattice
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS 'medialattice_app'@'127.0.0.1' IDENTIFIED BY '<强随机密码>';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, REFERENCES
  ON medialattice.* TO 'medialattice_app'@'127.0.0.1';
```

应用账号只拥有 `medialattice` 库所需的读写和迁移权限，不授予全局权限；请勿复用到其他数据库。若 MySQL 不监听默认的 `127.0.0.1:3306`（例如本仓库开发机使用本地 `3307`），在下一步的 `.env` 中修改 `DB_PORT` 或 `DB_HOST`。

### 3. 配置 `.env` 并执行迁移

```powershell
Copy-Item .env.example .env
```

编辑 `.env`：至少填写与上面一致的 `DB_PASSWORD`，按需调整 `DB_PORT`、`DB_NAME` 等；`.env` 已被 Git 忽略，不能提交。然后执行幂等迁移并启动：

```powershell
npm run db:migrate
```

### 4. 开发模式或演示模式

```powershell
npm run dev
```

浏览器打开 `http://127.0.0.1:5173/`；Vite 会把同源 `/api` 请求代理到 Express。按 Ctrl+C 或任一子进程异常退出时，脚本会停止另一方。

```powershell
npm run build
npm start
```

浏览器打开 `http://127.0.0.1:8787/`；这是单进程生产形态，由 Express 同时托管构建后的页面与 API。两种模式都只监听本机回环地址；当前可完成 root 首次初始化、登录与退出，并在资料库直接上传文件、查看列表和预览、下载原文件、二次确认后永久删除。数据库未启动、账号密码错误或迁移不完整时，服务会在监听前给出中文错误并以非零状态退出。

## 脚本与运行方式

> 下面这一条“截至 2026-12-28”的完整 TODO 原始状态是极简交付前的历史记录；其中“资料库仍为占位页”等旧描述已过时，以顶部极简可用版和 [交接文档](./交接文档.md) 为准。已验证的脚本和 15 项端到端结果见顶部。

截至 2026-12-28，已验证 `npm install`、`npm run dev`、`npm run build`、`npm start`、`npm test`（服务端 157 项）、`npm run test:e2e`（官方 Playwright 11 项：认证 9 + ADM-06 管理员导航 2，先构建再执行）、`npm run typecheck`、`npm run db:migrate`、`npm run reset:root-password`；`BASE-02` 与 `BASE-GATE` 均已勾选。启动前目录/MySQL/迁移检查、优雅退出与全局同源/Origin 校验已接入；当前运行可完成初始化、登录与退出，显示初始化/登录表单、资料库中文占位页和按角色显示的共享侧栏（仅 root 有“管理员”入口，`/admin` 为占位页，子管理员直达只显示无权限页），并暴露 API 骨架（公开可访问 `GET /api/setup/status`、`POST /api/setup/init` 与 `POST /api/auth/login`；需登录的 `GET /api/auth/me`、`POST /api/auth/logout` 与 `PATCH /api/auth/password`，以及仅 root 的 `GET /api/admins` 管理员列表、`POST /api/admins` 添加子管理员、`PATCH /api/admins/:id/status` 停用/启用、`POST /api/admins/:id/reset-password` 重置密码与 `DELETE /api/admins/:id` 删除子管理员接口），数据库或迁移有问题时会明确启动失败：

| 命令 | 目标用途 |
| --- | --- |
| `npm run dev`（及 `dev:server`、`dev:web`） | 同时或分别启动 Express API 与 Vite 开发服务器（`/api` 由 Vite 代理） |
| `npm run build` | 构建前端和后端 |
| `npm start` | 生产/演示模式：单个 Express 进程同时提供页面与接口 |
| `npm run db:migrate` | 对 MySQL 执行幂等迁移 |
| `npm test` | 服务端/协议自动化测试（Node.js 内置测试运行器） |
| `npm run test:e2e` | Playwright 浏览器端核心流程验收 |
| `npm run reset:root-password` | 服务器本机交互式重置 root 密码的维护命令 |

`npm run dev` 默认同时打开 `http://127.0.0.1:5173/`（Vite，`/api` 代理到 `http://127.0.0.1:8787`）和 API；按 Ctrl+C 或任一子进程异常退出时，`scripts/dev.mjs` 会停止另一方。演示模式请先 `npm run build`，再 `npm start`，默认打开 `http://127.0.0.1:8787/`。这些地址只监听本机回环地址。服务端收到 SIGINT/SIGTERM 时会停止接收新请求、等待在途请求结束（默认最多 10 秒，超时强制断开）、停止注入的后台任务并关闭连接池。`npm run test:e2e` 会自动先构建前后端，再启动隔离测试数据库上的生产服务并用 Playwright 驱动本机 Chromium；它不读写 `.env` 指向的真实资料数据，结束后会清理测试库与临时 `DATA_DIR`。

环境准备、MySQL 建库与最小权限账号、`.env` 配置和两种运行模式已在本节前面的“本地安装与启动”给出。后续仍需与 [开发TODO.md](./开发TODO.md) 的 `DOC-01`～`DOC-03` 一起补齐手动备份恢复（MySQL 与 `data/` 必须配套）、使用限制与逐条验收记录。**当前系统只在本地/受信环境使用，不能直接暴露公网。**

## 忘记 root 密码（仅服务器本机）

`npm run reset:root-password` 是唯一可用的密码恢复入口：它不经过 HTTP，也不能从浏览器或远程调用，只能在运行 MediaLattice 的服务器本机终端执行。

1. 登录服务器，进入项目根目录，确认当前终端可访问 `.env` 所指向的 MySQL，且数据库迁移完整。
2. 建议先在原终端按 Ctrl+C 停止服务。
3. 在 PowerShell 执行 `npm run reset:root-password`，按提示输入两次新密码（至少 8 个字符；真实终端不回显，也可通过管道 stdin 输入用于自动化）。命令拒绝任何命令行参数，不要把密码写在命令行、脚本参数或 shell 历史里。
4. 看到“root 密码已重置”后重新启动服务，用固定用户名 `root` 和新密码登录。root 的全部旧会话/旧 Cookie 立即失效；子管理员会话与资料不受影响。

两次输入不一致、密码过弱、EOF 取消、找不到 root 或配置/迁移/数据库错误都会以非零退出码结束，且不会改动旧密码。它不能恢复数据库密码或 MySQL 账号权限；若启动前检查失败，先按错误信息修复环境。命令的完整实现与测试证据见 [交接文档.md](./交接文档.md)。

## 参与开发

- 先读 [AGENTS.md](./AGENTS.md) 与[开发TODO.md](./开发TODO.md)；任务以 TODO 编号（如 `BASE-01`、`US-06`）为单位领取和交付，完成并验证后把 `[ ]` 改成 `[x]` 并注明日期或 commit。
- 一次只做一个可独立验证的小任务，先服务端/协议与测试，再做界面；不提前实现 P1 候选功能。
- 不提交 `.env`、真实密码、`data/` 下的用户文件、测试数据库、大体积或版权不明的测试素材。
