# AGENTS.md

面向在本仓库工作的 AI 编程代理。**开始任何任务前，先完整阅读本文件，再按第 2 节的顺序阅读需求文档与开发 TODO。**

## 1. 仓库是什么、现在到哪一步

- **项目**：MediaLattice —— 从浏览器打开、由自己掌控的媒体与文档归档系统。把视频、图片、音频、PDF、Word、Excel、文本等文件集中上传，支持一级目录/标签/描述归档、在线只读预览、下载原文件、二次确认后永久删除，以及 root 与子管理员权限管理。
- **当前阶段**：本地跑通、可完整演示的轻量第一版；云服务器公网部署是后续目标，本轮不实施。
- **仓库现状（2026-12-26 后持续更新）**：用户已授权开始逐步实现全部 TODO。工程底座 `BASE-01/03/04/05/06/07/08/09/10` 与 `BASE-GATE` 已完成并验证（`BASE-06` 为 Express 5 HTTP 骨架、统一错误/安全头/请求日志；`BASE-07` 接入 Vite/React 构建、Express 生产静态托管、SPA 回退与 `/api` JSON 404；`BASE-08` 已通过 `scripts/dev.mjs` 同时拉起 API 与 Vite，并验证构建后 `npm start` 单进程托管；`BASE-09` 在监听前安全准备 `DATA_DIR/uploads`、`chunks`、连接 MySQL 并断言迁移完整，失败中文报错并非零退出；`BASE-10` 已接入 SIGINT/SIGTERM 优雅退出，停止接收新请求、排空在途请求、停止注入的后台任务并关闭连接池；服务端测试共 129 项（含 AUTH-01 密码模块 6 项、AUTH-02 会话/Cookie 10 项、SEC-01 同源校验 7 项、AUTH-03 认证/角色守卫 7 项、AUTH-04 初始化状态 6 项、AUTH-05 root 首次初始化 6 项、AUTH-06 登录与失败限流 7 项、AUTH-07 退出与当前用户 6 项、AUTH-08 修改自己的密码 8 项、AUTH-09 root 密码本机维护命令 9 项）；AUTH-10 前端认证引导、AUTH-11 初始化和登录界面另由 Playwright 真实浏览器冒烟分别 11 项、14 项验证通过；已用干净副本按 README 验证 `npm ci` 与构建，启动失败矩阵和开发/生产页面冒烟通过，并修复本机 MySQL 重启后的 `caching_sha2_password` 冷缓存认证问题）；**B 阶段 `DB-01`～`DB-15` 与 `DB-GATE` 已完成**。**C 阶段进行中：`AUTH-01` 密码哈希与策略、`AUTH-02` 数据库会话/Cookie/过期清理、`AUTH-03` 认证中间件/默认 `/api` 门禁/角色守卫已验证（每次请求重新校验 Cookie 会话和启用管理员；未登录 401，子管理员访问 root 接口 403，公开白名单仅 setup status/init 与 login；真实生产冒烟通过）、`AUTH-04` 初始化状态接口已验证（公开只读 `GET /api/setup/status` 仅返回 `{initialized}`，未初始化 false，不泄露配置或数据库细节）、`AUTH-05` root 首次初始化已验证（公开 `POST /api/setup/init` 在事务中创建唯一 root 与首会话，显示名校验/默认 root，并发只能一个成功，重复 409，会话失败回滚，成功 201 并设置与 AUTH-02 相同 Cookie 属性）、`AUTH-06` 密码登录与失败限流已验证（公开 `POST /api/auth/login` 对未知用户/错误密码/停用账号统一 401，按 IP+用户名 15 分钟内 5 次失败后 429 并给 `Retry-After`，成功后更新 `last_login_at` 并建立数据库会话 Cookie，非法输入 400 不执行 scrypt，存储异常安全 500）、`AUTH-07` 退出与当前用户接口已验证（需登录的 `GET /api/auth/me` 只返回 id、username、displayName、role；`POST /api/auth/logout` 删除当前数据库会话并清 Cookie，旧 Cookie 立即 401 而其他会话仍有效）、`AUTH-08` 修改自己的密码已验证（需登录的 `PATCH /api/auth/password` 校验当前密码与新密码策略，在事务中用 `SELECT ... FOR UPDATE` 复核后更新 scrypt 哈希并撤销该账号全部会话，成功 204 并清 Cookie；并发改密仅一个成功，旧密码/旧会话/旧 Cookie 立即失效，子管理员改密不影响 root）、`AUTH-09` root 密码本机维护命令已验证（`npm run reset:root-password` 仅服务器本机 stdin 交互/管道输入，二次确认并拒绝命令行参数；事务中更新 root 哈希并撤销 root 全部会话，不影响子管理员会话；成功只输出撤销数量、不回显密码，无 HTTP 后门；真实 npm 脚本链与独立测试库冒烟通过）、`AUTH-10` 前端认证引导已验证（`web/src/api/client.ts` 统一同源 fetch/错误与任意 401 通知、`web/src/api/auth.ts` 响应校验、`AuthProvider.tsx` 启动串行读取 setup status→`/api/auth/me`、`AuthRoutes.tsx` 三角色路由守卫、`LibraryPage` 占位页与退出；加载完成前不闪现受保护内容，未初始化→`/setup`、已初始化未登录→`/login`、已登录→`/library`，刷新保持、退出与任意 401 清状态回登录；真浏览器冒烟 11 项通过且 375px 无横向溢出）、`AUTH-11` 初始化和登录界面已验证（`initializeRoot`/`loginAdmin` 同源 API 客户端；初始化页真实表单含密码、确认密码、可选显示名与“系统尚无管理员”说明，登录页真实表单含用户名、密码、加载禁用与中文错误；客户端空值/不一致校验，服务端密码策略/统一凭据错误/429 等待提示，失败不回填密码、成功后自动进入资料库；真浏览器冒烟 14 项通过且 375px 无横向溢出；初始化和登录表单已实现，`test:e2e` 仍未接入），并已提前落地 `SEC-01` 所有写请求的全局同源/Origin 校验（在 Cookie/JSON 解析前拒绝缺失或跨站 Origin；Vite `server.cors:false` 且代理保留 Host；开发代理与生产单服务冒烟通过）**。启动前检查、优雅退出与定时会话清理已接入，前端已实现加载页、三角色路由守卫、401 失效回登录、退出、初始化/登录表单与资料库中文占位页，但资料库业务仍未实现；`BASE-02` 的 `reset:root-password` 已随 AUTH-09 验证，仍待 `test:e2e` 接入后验证；管理员管理及上传等其余功能尚未实现（认证门禁已接入，初始化状态、root 首次初始化、登录、当前用户、退出、修改自己的密码接口与本机 root 重置命令已落地），当前不是可运行的完整应用；不要将尚未接入或未验证的脚本当作可用。其余任务见 `开发TODO.md` 勾选状态与 `交接文档.md` 的当前进度。
- **是否开始写代码以用户最新指令为准**。当前用户已明确授权按 TODO 推进；仍须遵守一次一个小功能、先测试、记录验证证据、更新文档、手动提交并推送的流程。

## 2. 权威文档与优先级

| 顺序 | 文档 | 地位 |
| --- | --- | --- |
| 1 | `需求文档-v0.5.md` | 产品与技术基线、需求的唯一权威来源（当前 v0.5，MySQL 版，2026-12-26） |
| 2 | `开发TODO.md` | 执行计划：任务编号、阶段门禁 GATE、验收索引 |
| 3 | `AGENTS.md`（本文件） | 协作约定与代理行为规则 |
| 4 | `README.md` | 面向人的项目总览与文档入口；当前不是已实现功能的操作手册 |

- 用户当前明确指令与仓库文档不一致时，以用户最新指示为准；若因此改变产品/技术基线，必须同步更新文档（见下）。
- 需求与 TODO 冲突时**以需求为准**。TODO 明确约定：路由名、组件名、依赖库、常量取值是可落地建议；需求写死的规则（MySQL、分块协议、默认值、支持格式、权限矩阵等）**不能改**。
- 需求没有指定的细节（会话有效期、限流阈值、密码最短长度、标签长度上限等）在实现时定下来，并集中为常量或配置，不要散落魔法数字。
- 不要静默改基线或缩范围。发现规则冲突、需求缺口或必须偏离基线时，先向用户说明并取得确认；产品决策变化要同步修改需求文档对应条目、升版本号并补需求文档的版本记录（第 13 节）与决策记录（第 11 节，D01–D16），而不是只改代码。
- 需求第 1.1、12 节列的是本轮不做的后续候选，不要当成本轮需求。

## 3. 第一版范围（P0，必须全部交付）

| 模块 | 必须做到 |
| --- | --- |
| 初始化 / 登录 / 退出 | 首次打开只显示设置 root 密码；无默认密码、无预置账号；用户名+密码登录；密码 scrypt 加盐哈希；会话持久，退出/停用/重置密码/删除后旧会话立即失效；登录失败有限流 |
| 账号管理（仅 root） | 添加、停用、启用、重置密码、删除子管理员；root 唯一且不可停用/删除/被重置；子管理员访问管理页面被拒，直接调用管理接口返回 403 |
| 分块上传与断点续传 | 多文件、拖拽、真实进度、暂停/继续、取消、失败重试；刷新/关闭重开/服务重启后未完成任务仍在，重选同一文件后只补缺失块 |
| 归档整理 | 标题、描述、一级目录、多标签；目录/标签增删改查；删除目录只解除关联；未归档是系统视图 |
| 浏览搜索 | 单页资料库；类型/目录筛选、按标题/原名/描述/标签搜索、按上传时间/标题/大小排序、分页 |
| 在线预览 | 图片、视频、音频、PDF、DOCX、XLSX/XLS/CSV、纯文本真实内容只读预览；不可预览或编码不支持时明确提示并可下载 |
| 下载 | 每个文件一键下载原始字节；原始文件名（中文/空格/特殊字符）正确；登录且会话有效才能下载；只支持单文件 |
| 删除 | 二次确认、显示标题并写明“删除后无法恢复”；永久删除元数据与磁盘文件；旧地址立即失效；不做回收站 |
| 界面适配 | 全站中文；375px 窄屏不横向溢出，可完成登录、浏览、搜索、预览、下载和删除 |

**明确不做（P1 / 后续候选）**：回收站；批量移动/删除/下载/ZIP；PPT/PPTX、旧版 `.doc` 在线预览；视频缩略图；网格/列表切换、收藏、操作日志、存储统计；多级目录、秒传、跨用户去重、对象存储、多存储后端；Redis、消息队列、Docker 强制要求、分布式部署；ORM、读写分离、高可用集群；游客访问、公开分享、普通成员、自助注册、邮箱/短信找回；在线编辑、转码、OCR、AI 打标、内容审核、评论、版本历史、审批流、移动 App、桌面同步客户端；本轮不做域名、HTTPS、云服务器采购与运维监控。

> 交付优先级：**只做本轮 P0**，不要为了 P1 功能拖延主线或顺手实现。

## 4. 技术基线（不可随意更换）

- 运行环境：**Node.js 24 LTS + npm**；**MySQL 8.0+**（InnoDB、utf8mb4，默认 `127.0.0.1:3306`）。脚本必须能在 Windows PowerShell 下运行（当前开发机为 Windows）。
- 语言：前后端统一 **TypeScript，开启 `strict`**。
- 后端：**Express 5**；拆分 `app.ts` 与启动入口 `server.ts`；REST API；错误统一为 `{ error: { code, message, details? } }`；所有输入校验在服务端。
- 前端：**React + Vite + TypeScript + React Router**；原生 CSS（CSS 变量 + 响应式布局）+ `lucide-react`；不引入重型 UI 组件库。
- 数据：元数据存 **MySQL**，用 `mysql2` 连接池、参数占位符、显式事务，`timezone: 'Z'`，所有时间按 UTC 保存和比较；**不引入 ORM，不保留 SQLite 或内存数据库回退**。迁移为 `server/sql/` 下的版本化 SQL，`schema_migrations` 记录版本、名称、校验值、应用时间；迁移 SQL 自身可重复执行。
- 文件：正式文件存 `DATA_DIR/uploads/`，分块临时文件存 `DATA_DIR/chunks/<uploadId>/`；数据库只存元数据；`data/` 运行时生成、加入 `.gitignore`、绝不提交，也绝不作为静态目录暴露。
- 登录会话：服务端 `sessions` 表 + 高熵随机令牌；数据库只存令牌哈希；原始令牌只放 **HttpOnly、SameSite=Lax**、由 `COOKIE_SECURE` 决定 Secure 的 Cookie；不使用无状态 JWT，不在 localStorage/sessionStorage 存登录凭据。
- 密码：Node.js `crypto.scrypt` + 每个密码独立随机盐，`timingSafeEqual` 比较；不保存、不返回、不记录明文密码。
- 预览：图片/音视频/PDF 用浏览器原生能力（支持 HTTP Range）；DOCX 用 `docx-preview`；XLSX/XLS/CSV 用 SheetJS（`xlsx`）；不在服务端转码，不依赖 LibreOffice 或外部转换服务。
- 测试：Node.js 内置测试运行器（服务端/协议）+ Playwright（浏览器端核心流程）。
- 部署形态：单个 Node.js 进程；开发时 Vite 代理 `/api` 到 Express；`npm run build` 后 `npm start` 由 Express 同时托管前端静态资源与 API。
- 明确不引入：ORM、SQLite、Redis、消息队列、对象存储、多存储后端、分布式组件；本轮不要求 Docker。

## 5. 配置默认值（需求 4.5 / TODO BASE-04，已写死）

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 本地只开本机 |
| `PORT` | `8787` | Web 服务端口 |
| `DB_HOST` | `127.0.0.1` | MySQL 地址 |
| `DB_PORT` | `3306` | MySQL 端口 |
| `DB_NAME` | `medialattice` | 需提前创建，utf8mb4 |
| `DB_USER` | `medialattice_app` | 应用专用最小权限账号 |
| `DB_PASSWORD` | 无默认值，**必填** | 只来自 `.env`/部署环境，不进仓库、日志、接口响应 |
| `DB_SSL` | `false` | 云数据库要求 TLS 时设 `true` |
| `DB_CONNECTION_LIMIT` | `10` | 连接池上限 |
| `DATA_DIR` | `./data` | 只放文件内容：`uploads/`、`chunks/` |
| `MAX_UPLOAD_BYTES` | `10737418240`（10 GiB） | 单文件上限，服务端强制校验 |
| `CHUNK_SIZE_BYTES` | `5242880`（5 MiB） | 默认分块，允许范围 1–16 MiB；由服务端决定并下发，会话内固定 |
| `UPLOAD_SESSION_TTL_HOURS` | `168`（7 天） | 未完成会话无活动过期时长 |
| `COOKIE_SECURE` | `false` | HTTPS 部署时设 `true` |

- 配置加载与校验集中在 `server/src/config.ts`（TODO `BASE-04/05`）；相对路径按项目根解析；错误消息指出变量名但不回显 `DB_PASSWORD`。
- 启动顺序：校验配置 → 创建 `DATA_DIR/uploads`、`DATA_DIR/chunks` → 连接 MySQL 并确认迁移完整 → 才开始监听；任一项失败给出中文错误并以非零状态退出，绝不回退 SQLite。

## 6. 不可违反的业务规则（速查，完整语义见需求文档）

### 6.1 角色、权限与数据归属（需求第 3 节）

- 角色只有：访客（未登录）、root（唯一最高管理员，固定用户名 `root`，首次初始化设置密码）、子管理员（内容管理员，不能管理账号）。不开放注册，没有普通成员。
- 所有管理员共享同一资料库，不按上传人隔离文件。root 和子管理员都可上传、编辑归档信息、预览、下载、删除文件（删除需二次确认）；只有 root 能管理账号。
- root 不能被停用/删除/经管理接口重置；不能创建第二个 root；两个并发初始化请求只能成功一个；初始化完成后不能再次初始化。
- **上传会话只属于创建它的管理员**：他人查询/续传/完成/取消一律按 404 处理，不泄露会话是否存在。
- 每个文件至多属于一个一级归档目录；同名或同内容再次上传生成新文件，不覆盖、不秒传、不去重。
- 删除子管理员：其已完成文件保留，`files.uploader_id` 置空、`uploader_name` 显示名快照保留；其未完成上传会话、`upload_parts` 与磁盘临时分块一并清理。删除目录只把文件的 `folder_id` 置空。两者都不删除文件。

### 6.2 分块上传、断点续传与一致性（需求第 6 节，核心）

- **所有文件统一走分块流程**（0 字节文件 0 块，可完成）。客户端用 `Blob.slice` 取块并在浏览器内算 SHA-256；默认每文件最多 2 个分块并发（可降为 1）。进度 = 服务端已确认分块字节数之和 / 声明总大小；只认服务端成功响应，在途块不计入。
- 指纹 = 原始文件名 + 文件大小 + 最后修改时间 + 文件开头和结尾各最多 64 KiB 内容的 SHA-256（小文件头尾都取整个文件；0 字节取空内容摘要；MIME 不参与）。前后端必须用同一固定、可测试的格式，并写一对固定测试向量（`US-01`）。
- 初始化只匹配“当前管理员 + 相同指纹 + `pending` + 未过期”的会话；并发相同 init 只能产生一个 `pending`（数据库唯一约束兜底）；恢复已有会话不覆盖其归档信息；已完成/已过期/同名的旧任务不匹配。
- 分块编号从 0 开始，`totalChunks = ceil(size / chunkSize)`；除最后一块外长度必须等于会话的 `chunkSize`，最后一块为剩余字节；索引必须是规范十进制非负整数，拒绝负数、小数、指数、符号、越界。块路径只用系统生成的 `uploadId` 和整数索引。
- 接口（全部要求登录 + 会话归属）：`POST /api/uploads/init`、`GET /api/uploads?status=pending`、`GET /api/uploads/:id`、`PUT /api/uploads/:id/parts/:index`（原始二进制 body，不再套 multipart，请求头带块 SHA-256）、`POST /api/uploads/:id/complete`、`DELETE /api/uploads/:id`。路由名可调整，但语义与权限必须一致。
- 服务端先流式写临时文件并校验实际长度与 SHA-256，成功后才原子改名为正式分块并写 `upload_parts`；不信任 `Content-Length`、客户端 MIME 或客户端指定的 `chunkSize`；错误块不记成功、不累计进度、不留垃圾。
- 重复块幂等：内容一致返回成功且不重复计量；内容冲突拒绝并保留原记录。只有成功收到新块才刷新会话活动时间与 `expiresAt`。
- 网络错误、超时、5xx 退避重试最多 3 次；4xx 校验失败不算成功；达到上限进入可继续/失败状态，手动继续只补缺块。暂停只中止发送、保留已收块；取消需确认并删除会话与临时分块，迟到请求不得再写入。
- 浏览器刷新/关闭重开后**必须由用户重新选择同一个文件**才能续传（页面不能自行读磁盘）；客户端重算指纹匹配原会话，并显示“已跳过 X 个已上传分块”；选择不匹配时明确提示，不把新文件接到旧 `uploadId`。相同 MySQL + 相同 `DATA_DIR` 重启后仍可续传。
- `complete`：缺块返回 409 并列出缺失索引；用流式合并（不得把整个文件读入内存），同时算完整 SHA-256 并核对总字节数；用同文件系统临时文件 + 原子重命名落盘；在 InnoDB 事务中用会话行锁（`SELECT ... FOR UPDATE`）或等效互斥 + 唯一约束，保证重复/并发 `complete` 只生成一条 `files` 记录并返回同一结果（幂等）。失败或崩溃不得留下可访问的“已完成”坏记录，会话保持可重试。取消或过期后不能再完成（过期返回 410 并提示重新上传）。
- 过期：默认无活动 7 天（`UPLOAD_SESSION_TTL_HOURS`），只清理 `pending` 会话及其分块/记录，绝不清理已完成文件；清理先在数据库按条件删除，再清理磁盘目录。取消/过期/删账号的分块清理与孤儿补偿见 `US-11`～`US-13`、`OPS-01`～`OPS-03`。

### 6.3 预览、下载、删除（需求 5.7–5.9、8.1）

- 预览必须登录且会话有效；只读，不修改原文件；音视频、PDF 支持单段 HTTP Range（`206`/`416` 语义见 `PV-02`）；支持格式必须真正看到内容，不能只给文件信息或下载。
- 格式与上限：图片 JPG/JPEG/PNG/GIF/WebP/BMP/SVG；视频 MP4/WebM 等浏览器可播格式；音频 MP3/WAV/OGG/M4A 等；PDF 内嵌只读；DOCX 用 docx-preview；XLSX/XLS/CSV 用 SheetJS（每表最多展示前 500 行、前 50 列，不执行宏、不重算公式）；纯文本 TXT/MD/LOG/JSON 等最多展示前 200 KB（UTF-8 解码失败提示下载）；PPT/PPTX、旧 `.doc`、压缩包、未知格式只提示“暂不支持在线预览”并允许下载。
- 上传内容一律不可信：文本用文本节点转义显示；Markdown 不渲染成富文本；HTML 不执行；SVG 只作 `<img>` 显示、不内联进 DOM；DOCX/Office 在禁脚本的沙箱或隔离容器中渲染，清理危险属性与链接、限制外部资源；不执行上传内容中的脚本或宏。预览加载失败不影响下载和删除。
- 下载 `GET /api/files/:id/download`：流式返回原文件完整字节；`Content-Disposition: attachment` + RFC 5987 `filename*=UTF-8''...` 正确编码原始文件名，并去掉 CR/LF/NUL；文件名只用于展示，不参与路径；本轮只支持单文件下载。
- 删除 `DELETE /api/files/:id`：任何已登录管理员可用；前端必须二次确认，明确显示文件标题和“删除后无法恢复”；确认后永久删除数据库记录、关联与磁盘文件，旧预览/下载地址立即 404，重启不复活；目录记录与子管理员账号不受影响；不做批量删除。

### 6.4 安全底线（需求 8.1）

- 权限在服务端强制执行，前端隐藏按钮不算数；除登录、初始化等必要白名单外，页面与所有 `/api/files`、`/api/folders`、`/api/uploads`、`/api/admins` 等接口都必须校验有效会话和角色。
- 退出、停用、删除账号、重置密码、修改自己密码后，相关旧会话立即失效；会话失效或账号停用统一返回 401，越权返回 403。
- 所有非 GET/HEAD 写请求校验同源/Origin（缺失或跨域 403），结合 `SameSite=Lax` Cookie 做 CSRF 防护；不用 GET 执行修改，不开放宽松 CORS。
- 路径安全：`storage_key`、`uploadId`、整数索引由服务端生成；原始文件名永不参与磁盘路径；所有落盘路径验证解析后仍在对应根目录内；拒绝 `..`、盘符、绝对路径、编码绕过、符号链接越界；`/uploads`、`/chunks`、`/data` 不静态暴露。
- 错误响应和日志不得包含密码、会话令牌、Cookie、哈希、数据库密码、SQL、堆栈、服务器绝对路径；安全响应头（`nosniff`、CSP、frame 限制、Referrer-Policy 等）按 `SEC-03` 落实；敏感文件响应避免公共缓存。

## 7. 目录骨架与代码落点

下列是规划目录与落点示意；当前已落地工程底座文件、`scripts/dev.mjs`、服务端配置层、`server/src/app.ts`、`server/src/server.ts`、`server/src/http-server.ts`、`server/src/startup.ts`、`server/src/shutdown.ts`、`server/src/static-web.ts`、`server/src/storage/directories.ts`、`server/src/db/`、`server/src/middleware/` 的通用错误/安全头/请求日志/同源校验/认证与角色守卫与默认 API 门禁、`server/src/services/password.ts`（scrypt 密码哈希与策略）、`server/src/services/session.ts` 与 `session-cookie.ts`（数据库会话、过期清理、Cookie）、`server/src/services/setup.ts`、`login.ts`、`login-rate-limit.ts`、`password-change.ts`、`root-password-reset.ts`（本机 root 密码重置）与 `server/src/cli/reset-root-password.ts`、`server/src/routes/setup.ts`、`auth.ts`、`api.ts`（初始化状态、root 首次初始化、登录、退出/当前用户、修改自己的密码与业务路由聚合）、`server/sql/001_initial_schema.sql`、`web/index.html` 与 Vite 配置、前端认证引导、初始化/登录表单与资料库占位页，以及配置、数据库、应用骨架、静态托管、启动前检查、优雅退出、密码哈希、会话/Cookie、同源/认证、初始化状态与 root 密码本机重置测试（含测试辅助）。其余业务实现待补。示意图中的 `[待创建]` 不再逐一同步，**实际文件与进度以仓库内容和 `交接文档.md` / `README.md` 为准**；改变结构须同步更新本节与 `README.md`。

```text
package.json                 # [已落地] npm workspaces：server、web；根统一脚本（BASE-01/02）
.env.example / .gitignore    # [已落地] 配置示例（无真实密码）/ 忽略 .env、data/、node_modules、dist、测试产物
scripts/dev.mjs              # [已落地] 同时启动 API 与 Vite；子进程失败时清理另一方（BASE-08）
server/                      # [目录已建] Express + TypeScript
  sql/                       # [目录已建] 版本化 MySQL 迁移（DB-01）
  src/                       # [部分已落地] config.ts、app.ts、server.ts、http-server.ts、startup.ts、shutdown.ts、static-web.ts、routes/（HTTP 骨架、启动检查、优雅退出、静态托管、初始化、登录、退出/当前用户与修改自己的密码路由；其余业务路由待补）
    cli/                     # [已落地] reset-root-password.ts：仅本机运行、拒绝命令行参数、stdin/TTY 两次输入确认，重置 root 并撤销其全部会话（AUTH-09）
    db/                      # [已落地] MySQL 连接池、迁移器、事务、错误映射
    middleware/              # [部分已落地] 统一错误/JSON 404、安全响应头、请求日志、全局同源/Origin 校验、认证与角色守卫、默认 /api 门禁；业务路由待补
    routes/                  # [部分已落地] setup.ts（公开初始化状态与 root 首次初始化）、auth.ts（公开登录与失败限流、需登录的退出、当前用户与修改自己的密码）、api.ts（业务路由聚合）；其余路由待补
    services/                # [部分已落地] password.ts、session.ts、session-cookie.ts、setup.ts、login.ts、login-rate-limit.ts、password-change.ts、root-password-reset.ts：密码哈希策略、数据库会话/Cookie/过期清理与按会话 ID 撤销、初始化状态与 root 首次初始化、密码登录与失败限流、修改自己的密码、本机 root 密码重置；其余业务规则与上传状态机待补
    storage/                 # [部分已落地] directories.ts 安全创建 uploads/chunks；正式文件存储与分块待补
    utils/                   # [目录已建] 哈希、文件指纹、MIME、文件名与校验工具
  tests/                     # [部分已落地] 配置、数据库、应用骨架、静态托管、启动前检查、优雅退出、密码哈希、会话与 Cookie、同源/Origin 校验、认证与角色守卫、初始化状态、root 首次初始化、登录/失败限流、退出/当前用户、修改自己的密码与 root 密码本机重置接口共 129 项；其余协议测试待补
web/                         # [部分已落地：认证引导、初始化/登录表单与资料库占位页] React + Vite + TypeScript；index.html、vite.config.ts、package.json（含 @playwright/test@1.51.1）已创建
  src/                       # [部分已落地] 入口 main.tsx / App.tsx（BrowserRouter + AuthProvider + AuthRoutes）；业务功能待补
    api/                     # [部分已落地] client.ts（同源 fetch/统一错误/401 通知）、auth.ts（setup status/me/logout/initializeRoot/loginAdmin）
    components/              # [目录已建] 跨功能复用的界面组件
    features/                # [目录已建] 按业务域组织的界面与交互
      admins/                # [目录已建] 账号管理（仅 root）
      auth/                  # [部分已落地] AuthProvider.tsx、AuthRoutes.tsx（启动引导/401 失效/三角色路由守卫）
      library/               # [目录已建] 资料库浏览、搜索、筛选与归档编辑
      preview/               # [目录已建] 各格式只读预览
      uploads/               # [目录已建] 上传队列、进度与断点续传
    pages/                   # [部分已落地] SetupPage/LoginPage 真实初始化和登录表单、LibraryPage 中文占位页（含退出按钮）
    styles/                  # [部分已落地] global.css：认证加载/错误页、资料库头部与 375px 响应式样式
  dist/                      # [构建时生成，不提交] 由 Express 托管（BASE-07）
tests/e2e/                   # [目录已建] Playwright 浏览器核心流程测试
data/uploads/                # [运行时生成，当前未创建，不提交] 正式文件（storage_key）
data/chunks/<uploadId>/      # [运行时生成，当前未创建，不提交] 分块临时文件
```

- `.gitkeep` 只用于让 Git 跟踪空目录；目录中写入真实文件后可以删除该占位文件。`data/` 与 `web/dist/` 不是本轮目录初始化创建的，也不得提交。
- TODO 阶段与模块：A 工程底座、B 数据库、C 认证/会话、D 子管理员、E 归档接口、F 资料库页面、G 服务端上传、H 浏览器上传队列、I 预览、J 下载、K 删除、L 安全、M 运维清理、N 测试/文档。
- 先做服务端上传协议与自动化测试（G），再做浏览器上传队列（H）；I/J/K 可并行。工程配置、配置层、MySQL 数据基础、Express HTTP 骨架、静态页面托管、统一开发入口、启动前目录/MySQL/迁移检查与优雅退出已落地，但业务源码、协议测试与多数脚本尚未完成；不能把占位页或 HTTP 骨架当作完整可运行工程。目录布局总览见 `README.md`。

## 8. 工作方式与完成定义

1. **先定位任务**：读需求对应章节 + TODO 中任务编号与所属阶段 GATE；明确输入、输出、边界与验证方式，再动手。一次只做一个可独立完成、可独立验证的小功能。
2. **按顺序推进**：`A → B → C → D → E → F → G → H → I/J/K → L/M → N`；每个阶段所有任务完成且该阶段 `*-GATE` 全部通过后，才能进入下一阶段。`SEC-01` 的 CSRF/Origin 校验和 `OPS-02` 的清理任务要与认证、取消/过期同步实现，不能拖到最后。
3. **测试与证据**：用 Node.js 内置测试运行器写服务端/协议测试，Playwright 写浏览器流程；测试使用独立 MySQL 测试库（如 `medialattice_test`）和每次临时 `DATA_DIR`，开始前迁移/清空、结束后释放连接并清理，不污染真实资料；不提交大体积或版权不明素材。并发 `complete`、取消竞态等要尽量用两个独立 HTTP 请求真实验证，而不只是 mock。
4. **完成一项就记账**：验证通过后把 `开发TODO.md` 中对应 `[ ]` 改为 `[x]`，建议附日期或 commit；只有代码没有验证证据的任务保持未勾选。不要一次勾选未验证的任务，不要跳过 GATE。
5. **最终验收**：需求第 9 节 21 条（AC1–AC21）逐条有“通过/未通过、验证方式或测试名、日期”的证据；TODO 附录是验收编号到任务的索引。核心闭环 AC21：上传添加并归档 → 在线预览真实内容 → 修改标题/目录/标签 → 下载到本地与原文件一致 → 二次确认删除；在线预览、下载、删除不能延期或用“仅提供下载”替代。
6. **文档同步**：新增或改变命令、配置项、目录结构、接口时，同步更新 `README.md`、`AGENTS.md`、`.env.example` 与需求文档对应处；需求基线变化必须升版本号并记录（见第 2 节）。README 的“当前状态”和脚本可用性必须与实际一致，不要把尚未创建的命令写成可用。
7. **安全与卫生**：不提交 `.env`、真实密码/token、`data/`、`node_modules/`、`dist/`、测试数据库、临时截图和大素材；`.env.example` 只放占位值；日志脱敏。新增依赖前确认与基线不冲突、保持轻量、不引入重型框架、ORM 或额外基础设施；不要为未确认的 P1 功能写代码。

## 9. 开工前 30 秒自查

- [ ] 我读的是 `需求文档-v0.5.md`（当前 v0.5 基线）和最新的 `开发TODO.md` 吗？现在是否已被用户授权开始实现？
- [ ] 任务属于本轮 P0，对应哪个 TODO 编号和 GATE？有没有顺手做 P1、改基线、引入 SQLite/ORM/Redis？
- [ ] 权限是否在服务端校验？上传是否符合第 6.2 节协议？原始文件名是否绝不进入磁盘路径？
- [ ] 是否使用独立测试库 + 临时 `DATA_DIR`？大文件是否流式处理？验证证据是否已取得后再勾选 TODO？
