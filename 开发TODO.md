# MediaLattice 开发 TODO

> 依据：[需求文档 v0.5](./需求文档-v0.5.md)（下文简称“需求”）。只做本轮 P0；需求 1.1 和 12 中列为后续版本的 P1 不做。
>
> 用法：一个任务尽量对应一个可独立完成、可独立验证的小功能。完成一项就把方括号改成 `x`，建议顺手写上日期或 commit。阶段门禁（GATE）全部通过再进入下一阶段。
>
> 约定：路由名、组件名、依赖库和常量取值是便于落地的建议；需求已经写死的规则（MySQL、分块协议、默认值、支持格式等）不能改。需求没有指定的细节（会话有效期、限流阈值、密码最短长度、标签长度上限等）在实现时定下来，并集中成常量或配置。
>
> 极简交付记录（2026-12-28，优先于下面的完整 TODO 历史记录）：用户调整优先级为“能用就行”，要求保留已有地基并先做出能上传、查看、预览、下载、删除的可用版本，完成后告知。该版本已实现并通过 `npm run typecheck`、`npm run build`、服务端 157 项、Playwright 15 项（原 11 + 新增 `tests/e2e/files.spec.ts` 4）。本文件的原完整 TODO 是规范基线，**极简交付没有逐项完成整套规范**：实现为整文件直接上传，不含分块/断点续传、目录标签、管理员页面操作等；下方及文中的任务勾选保留历史，不因极简版勾选任何未完成项，也不要自动恢复旧目标。最新实况、验收范围和限制以 [README.md](./README.md) 顶部及 [交接文档.md](./交接文档.md) 的极简交付章节为准；如后续继续完整 TODO，再由用户明确授权。
>
> 历史完整 TODO 进度（2026-12-28 极简交付前，后续 ADM-07 等为原计划）：用户此前授权开始实现。工程底座中 `BASE-01`～`BASE-10` 与 `BASE-GATE` 已完成验证；B 阶段 `DB-01`～`DB-15` 与 `DB-GATE` 已完成并验证（`server/tests/db.test.ts` 18 项 + 配置 10 项 + 应用骨架 9 项 + 静态托管 5 项 + 启动前检查 8 项 + 优雅退出 7 项 + 密码模块 6 项 + 会话服务与 Cookie 10 项 + SEC-01 同源校验 7 项 + AUTH-03 认证/角色守卫 7 项 + AUTH-04 初始化状态 6 项 + AUTH-05 首次初始化 6 项 + AUTH-06 登录与失败限流 7 项 + AUTH-07 退出和当前用户 6 项 + AUTH-08 修改自己的密码 8 项 + AUTH-09 root 密码本机维护命令 9 项 + ADM-01 管理员列表接口 4 项 + ADM-02 添加子管理员接口 6 项 + ADM-03 停用/启用和重置密码接口 7 项 + ADM-04 删除子管理员及数据衔接 6 项 + ADM-05 root 不可变保护 5 项，共 157 项服务端测试通过；官方 `tests/e2e/auth.spec.ts` 9 项与 `tests/e2e/admin-navigation.spec.ts` 2 项（共 11 项）通过；`npm run typecheck`、`npm run build` 通过）。`BASE-02` 的统一脚本已全部验证：`reset:root-password` 随 AUTH-09 验证，`test:e2e` 已接官方 Playwright 配置与用例。C 阶段已完成：AUTH-01 密码哈希与策略、AUTH-02 会话服务与 Cookie（含过期清理）、AUTH-03 认证中间件与角色守卫、AUTH-04 初始化状态接口、AUTH-05 root 首次初始化与首会话、AUTH-06 登录与失败限流、AUTH-07 退出和当前用户接口、AUTH-08 所有角色修改自己的密码、AUTH-09 root 密码本机维护命令、AUTH-10 前端认证引导（Playwright 真浏览器冒烟 11 项）、AUTH-11 初始化和登录界面（Playwright 真浏览器冒烟 14 项且 375px 无横向溢出）、AUTH-12 官方 Playwright 认证测试（9 项覆盖并发初始化、限流、刷新/重启会话、退出/改密/停用/删除后的旧会话 401 与本机 root 重置）均已验证，AUTH-GATE 门禁通过；并已提前落地 `SEC-01` 全局 Origin/同源校验（覆盖后续全部业务写接口）。D 阶段在极简交付前已验证 ADM-01 管理员列表接口、ADM-02 添加子管理员接口、ADM-03 停用/启用和重置密码接口与 ADM-04 删除子管理员及数据衔接、ADM-05 root 不可变保护与 ADM-06 管理员页面路由和导航（共享 AppShell 仅 root 在侧栏看到“管理员”，可进入 root 专属 `/admin` 占位页；子管理员直达 `/admin` 只看到无权限页且不请求管理员数据，未登录被送到登录页；服务端权限仍独立校验；`tests/e2e/admin-navigation.spec.ts` 2 项通过）。原下一步 ADM-07 管理员页面尚未实现，已暂停。

## 0. 实施顺序与完成定义

| 里程碑 | 做完什么 | 主要模块 | 此时能演示什么 |
| --- | --- | --- | --- |
| M0 能启动 | 工程骨架、配置、MySQL 迁移、错误处理 | A、B | 建库、迁移、启动前端和 Express；数据库配置错会明确报错 |
| M1 能登录 | 初始化 root、登录会话、子管理员管理 | C、D | root 初始化、登录、添加和停用子管理员 |
| M2 能归档和找到 | 归档数据、目录标签、资料库查询和页面 | E、F | 看到资料库、按类型/目录/搜索/排序浏览 |
| M3 能上传和续传 | 分块协议、服务端状态机、浏览器上传队列 | G、H | 多文件上传，暂停/继续，刷新和重启后续传 |
| M4 主流程闭环 | 在线预览、下载到本地、永久删除 | I、J、K | 上传 → 预览 → 编辑归档 → 下载 → 删除 |
| M5 验收交付 | 安全收口、异常恢复、自动化测试、README、逐条验收 | L、M、N | 按需求第 9 节 21 条验收项完整走通 |

**阶段内推荐顺序**：A → B → C → D → E → F → G → H → I/J/K（可并行）→ L/M → N。
**依赖提醒**：C 的 CSRF/Origin 校验和 L 的安全中间件应随认证一起做，不要等最后；M 的清理任务要和 G 的取消、过期一起做，否则测试会留下分块垃圾。

---

## A. 工程底座与配置（BASE）

目标：先把“能安装、能启动、能构建、配置错会明确失败”的基础打牢，不在这一阶段写业务。

- [x] **BASE-01 建立 npm workspaces 工程**：根 `package.json` 配置 `server`、`web` 两个 workspace；根目录和两个子项目开启 TypeScript `strict`；固定 Node.js 为 24 LTS，提交一致的 lockfile。（2026-12-26 完成；`npm ls --workspaces --depth=0`、`npm run build` 通过）
- [x] **BASE-02 建立统一脚本**：根目录至少提供 `dev`、`dev:server`、`dev:web`、`build`、`start`、`test`、`test:e2e`、`db:migrate`、`reset:root-password`；确认每个脚本在 Windows PowerShell 下可运行。（2026-12-28 完成；根目录脚本都在 Windows PowerShell 下实测；`npm run test:e2e` 先构建前后端，再由 `web` workspace 执行 `playwright test --config ../tests/e2e/playwright.config.ts`，使用独立 `medialattice_test` 数据库、临时 `DATA_DIR` 与本机 full Chromium 执行官方 9 项端到端认证测试，全部通过；`reset:root-password` 已由 AUTH-09 的真实 npm 脚本链测试验证；`npm test` 当时 129 项（ADM-01 后全量 133 项）、`npm run typecheck`、`npm run build` 通过）
- [x] **BASE-03 建立目录和忽略规则**：创建 `server/`、`web/`、`server/sql/`、`.env.example`、`.gitignore`；忽略 `node_modules`、`dist`、`.env`、`data/`、测试产物和临时文件；`data/` 只在运行时生成，不提交任何用户文件或示例密钥。（2026-12-26 完成；`git status` 确认 .env/.runtime/dist 未入库）
- [x] **BASE-04 实现并校验全部配置项**（`server/src/config.ts`）：加载 `.env`；支持 `HOST=127.0.0.1`、`PORT=8787`、`DB_HOST=127.0.0.1`、`DB_PORT=3306`、`DB_NAME=medialattice`、`DB_USER=medialattice_app`、`DB_PASSWORD`（无默认值，缺失/空值直接报错）、`DB_SSL=false`、`DB_CONNECTION_LIMIT=10`、`DATA_DIR=./data`、`MAX_UPLOAD_BYTES=10737418240`、`CHUNK_SIZE_BYTES=5242880`、`UPLOAD_SESSION_TTL_HOURS=168`、`COOKIE_SECURE=false`。（2026-12-26 完成；`server/tests/config.test.ts` 10 项通过）
- [x] **BASE-05 配置边界校验**：校验端口、数字范围和整数类型；`CHUNK_SIZE_BYTES` 必须在 1–16 MiB；`DATA_DIR` 相对路径按项目根解析；布尔值明确解析；错误消息指出变量名但不回显 `DB_PASSWORD`。（2026-12-26 完成；`server/tests/config.test.ts` 覆盖默认值、边界、非法值、加载与不泄露密码）
- [x] **BASE-06 建立 Express 5 应用骨架**：拆分 `app.ts` 和启动入口 `server.ts`；启用基础安全响应头、JSON 请求体大小限制、请求日志和统一错误处理器；API 错误统一为 `{ error: { code, message, details? } }`，开发环境也不把堆栈、SQL、绝对路径、Cookie 返回给客户端。（2026-12-26 完成；`server/tests/app.test.ts` 9 项，全服务端 36 项通过；`npm run typecheck`、`npm run build` 通过；构建产物 `server/dist/server.js` 启动后 `GET /api/not-there` 冒烟得到 JSON 404、安全响应头、`X-Request-Id` 与一条脱敏请求日志）
- [x] **BASE-07 配置 Vite + React + TypeScript**：开发时 Vite 将 `/api` 代理到 Express；生产构建输出到 `web/dist`，由 Express 托管静态资源和 SPA 回退；`/api/*` 的 404 仍然是 JSON，不能回退成 HTML；`data/` 永远不能被静态托管。（2026-12-26 完成；`server/src/static-web.ts`、`app.ts` 静态挂载与 `server/tests/static-web.test.ts` 5 项覆盖 SPA/深链、API JSON 404、静态目录白名单、点文件与穿越拒绝、缺 `index.html`；Vite 代理配置读取同一 `PORT`。`npm run typecheck`、`npm test` 41 项、`npm run build` 全通过；生产构建冒烟：页面/资源/深链 200、API 404 JSON 且 `no-store`、请求日志含完整 `/api` 路径；分别启动 Express 与 Vite 后代理冒烟通过。统一 `npm run dev`/`npm start` 的脚本验证留待 `BASE-08`）
- [x] **BASE-08 打通两种运行模式**：开发时用一条 `npm run dev` 同时启动 API 和 Vite；演示时 `npm run build` 后 `npm start`，只开一个 Node 服务即可访问页面和接口；确认访问地址默认只在本机。（2026-12-26 完成；`scripts/dev.mjs` 统一启动 `dev:server` 与 `dev:web`，任一子进程异常退出时按进程树停止另一个并非零退出；真实冒烟确认 `127.0.0.1:5173` 的 Vite 页面、经代理的 `/api` JSON 404 与 `127.0.0.1:8787` API 同开，结束 Vite 后无残留监听与进程。`npm start` 冒烟确认仅单个 `127.0.0.1:8787` 监听进程，页面/哈希资源/HTML 导航深链 200、`/api` 仍 JSON 404、安全头存在，清理后无残留）
- [x] **BASE-09 实现启动前检查**：先校验配置、创建 `DATA_DIR/uploads`、`DATA_DIR/chunks`，再连接 MySQL 并确认迁移完整，全部成功才开始监听；任一项失败给出中文可理解的错误并以非零状态退出，绝不回退到 SQLite 或内存存储。（2026-12-26 完成；`server/src/startup.ts` 按“目录 → MySQL 连接/查询 → 迁移断言 → 监听”执行且失败自动释放连接；`server/src/storage/directories.ts` 安全创建 `uploads`/`chunks`；`server/src/http-server.ts` 只在检查通过后监听。`server/tests/startup.test.ts` 8 项覆盖目录创建/错误、连接或迁移失败不监听/不泄漏、真实 MySQL 成功启动与请求日志；`npm test` 49 项、typecheck、server build 通过；真实子进程冒烟：目录冲突与数据库连接失败均以退出码 1 退出且无监听，成功启动返回 API 404 JSON，退出后端口释放）
- [x] **BASE-10 加入优雅退出**：接到 SIGINT/SIGTERM 后停止接收新请求、关闭连接池和定时任务；异常退出不能让已经完成的文件或已确认分块丢失。（2026-12-26 完成；`server/src/shutdown.ts` 提供幂等的关闭控制器与 SIGINT/SIGTERM 处理器：先停止接收监听并释放在途请求（默认最多等 10 秒，超时强制断开），再等待注入的后台任务 `stop()`，最后 `pool.end()`；`server/src/server.ts` 已接入。`server/tests/shutdown.test.ts` 7 项覆盖在途请求排空、新连接被拒、超时强断、后台任务与连接池失败仍继续清理、重复关闭幂等、双信号与重复信号、非法等待时间；全服务端 `npm test` 56 项通过，typecheck 与根 `build` 通过。真实子进程冒烟先确认 API 404 正常，再分别触发 SIGINT/SIGTERM：打印安全关闭日志、退出码 0 并释放端口（Windows 下通过预加载脚本在子进程内投递信号事件，未做操作系统控制台信号投递）；已有文件/状态存储将在后续模块落地时复用同一生命周期）
- [x] **BASE-GATE 门禁**：本地空目录能按 README 安装和构建；删除或写错 `DB_PASSWORD`、写错数据库名、停掉 MySQL 时，启动均明确失败且不是静默成功；开发代理和生产单服务两种模式都能打开空壳页面。（2026-12-26 通过；用 `git clone --no-hardlinks` 的干净副本、无 `.env`/无 `node_modules` 按 README 执行 `npm ci`（184 包）与 `npm run build` 成功；真实进程冒烟：缺失/错误 `DB_PASSWORD`、错误 `DB_NAME`、未启动 MySQL 或数据库端口不可达均在监听前以退出码 1 和中文错误失败、无 8787 监听且不泄露密码/根路径。`npm run dev` 下 5173 页面/React 入口 200、经 Vite 代理的 `/api/not-there` 为 JSON 404、8787 API 同时可用；`npm start` 下 8787 单服务页面/哈希脚本 200、占位文案存在、带 `Accept: text/html` 的 `/library/placeholder` 200、`/api/not-there` 为 JSON 404，清理后端口全部释放。另修复真实 MySQL 重启后 `caching_sha2_password` 冷缓存导致的登录认证失败：仅回环非 TLS 连接允许 RSA 公钥获取，远程连接仍需 `DB_SSL=true`；重启后迁移与 SIGINT 启动冒烟通过。`npm test` 57 项、`npm run typecheck`、`npm run build` 通过）

---

## B. MySQL 数据模型与迁移（DB）

目标：先把表、约束、索引和迁移机制定对，再写业务查询。MySQL 是唯一数据源，不引入 ORM，不保留 SQLite 回退。

- [x] **DB-01 实现版本化迁移器**：在 `server/sql/` 放置按序号命名的迁移 SQL；运行时创建 `schema_migrations` 记录版本、名称、校验值、应用时间；按顺序应用且记录已应用版本。迁移 SQL 自身也要可重复执行（如 `CREATE TABLE IF NOT EXISTS`），因为 MySQL DDL 不是事务性的。（2026-12-26 完成；`server/src/db/migrate.ts`，`db.test.ts` 覆盖空库应用、重复应用、SQL 重复执行、校验值篡改、未知版本与缺表）
- [x] **DB-02 统一 MySQL 连接池**：用 `mysql2` 创建连接池；配置 `timezone: 'Z'`、连接上限、连接等待、错误释放；`DB_SSL=true` 时按 mysql2 的 TLS 选项连接；业务连接池不启用多语句执行，所有业务输入走参数占位符。（2026-12-26 完成；`server/src/db/pool.ts`，`db.test.ts` 覆盖 UTC 会话、参数占位符、拒绝多语句；同日补充：本机回环地址且 `DB_SSL=false` 时允许 `caching_sha2_password` 获取 RSA 公钥，远程或 TLS 连接不启用，并由专项测试覆盖）
- [x] **DB-03 实现事务辅助函数**：提供获取连接、`beginTransaction`、提交、回滚和释放；异常路径一定回滚和释放；约定所有时间以 UTC 写入和比较，避免本机时区变化引起会话、上传过期判断错误。（2026-12-26 完成；`server/src/db/transaction.ts`，`db.test.ts` 覆盖提交、回滚与会话 UTC）
- [x] **DB-04 建 `admins` 表**：字段覆盖 `id`、唯一 `username`、`display_name`、`password_hash`、`role`（只允许 `root`/`subadmin`）、`is_active`、`created_at`、`last_login_at`；用唯一约束或等效机制保证系统中最多只有一个 root 记录，不能靠应用层“先查再插”单独保证。（2026-12-26 完成；`001_initial_schema.sql`，`db.test.ts` 覆盖唯一 root、root 固定用户名与唯一 username）
- [x] **DB-05 建 `sessions` 表**：字段覆盖 `id`、`admin_id`、唯一 `token_hash`、`expires_at`、`created_at`、`last_seen_at`；`admin_id` 关联 `admins` 并在删除账号时级联删除会话；按账号和过期时间建索引。只存令牌哈希，不存原始令牌。（2026-12-26 完成；`db.test.ts` 覆盖外键级联与索引）
- [x] **DB-06 建 `folders` 表**：字段覆盖 `id`、唯一 `name`、`created_by`、`created_at`；删除创建者不删除目录，`created_by` 可置空；目录名和保留名称的校验放在服务层和必要的数据库约束中。（2026-12-26 完成；数据库唯一/非空约束与外键置空已测；保留名称由服务层在 E 阶段实现）
- [x] **DB-07 建 `files` 表**：字段覆盖需求 4.4 的完整列表，另加可筛选的系统类型字段或等效索引方案；`storage_key` 系统生成且唯一；`size` 用无符号大整数；`folder_id` 外键在目录删除时置空；`uploader_id` 在账号删除时置空；`uploader_name` 非空并保留上传时显示名快照；`uploaded_at` 必填。（2026-12-26 完成；`db.test.ts` 覆盖唯一 storage_key、CHECK、目录/上传人外键动作与快照保留）
- [x] **DB-08 建 `tags`、`file_tags` 表**：标签名唯一；`file_tags` 用 `(file_id, tag_id)` 联合主键，两个外键分别在文件或标签删除时清理关联；不要在删除文件时误删仍被其他文件使用的标签（或按清理策略安全回收无引用标签）。（2026-12-26 完成；`db.test.ts` 覆盖标签唯一、联合主键、删除文件/标签时只清理关联）
- [x] **DB-09 建 `upload_sessions` 表**：覆盖 `id`、`admin_id`、`fingerprint`、`original_name`、`mime_type`、`declared_size`、`chunk_size`、`total_chunks`、`status`、时间字段、`expires_at`、`completed_file_id`；另存可选的上传批次归档信息（目录、标签、描述），字段/JSON 形式自定但要可恢复；`completed_file_id` 外键指向 `files`。（2026-12-26 完成；归档信息为 `archive_title`/`archive_description`/`archive_folder_id`/`archive_tags` JSON）
- [x] **DB-10 建 `upload_parts` 表**：覆盖 `(upload_id, part_index)` 主键、`size`、`sha256`、`received_at`；`upload_id` 外键删除上传会话时级联删除分块记录；校验 `part_index >= 0`、大小和摘要长度合法。上传会话保留 `chunk_size` 快照，之后修改全局分块配置不影响旧会话。（2026-12-26 完成；`db.test.ts` 覆盖主键重复、size/sha 约束、负数索引拒绝与会话删除级联）
- [x] **DB-11 为上传会话增加并发约束**：同一管理员 + 相同指纹 + 尚未完成且未过期的会话必须唯一匹配；用数据库唯一约束（例如按状态生成的唯一键）或等效的可靠机制，防止并发初始化产生两条 pending；过期状态和新会话创建不会卡在旧唯一键上。（2026-12-26 完成；生成列 `pending_guard` + `(admin_id, fingerprint, pending_guard)` 唯一键，`db.test.ts` 覆盖 pending 冲突与 cancelled/expired 后可重建；服务层须先将过期 pending 标记 expired）
- [x] **DB-12 明确完成与删除的外键语义**：同一上传只生成一个 `files` 记录；已完成上传会话要保留足够久以支持重复 `complete` 返回同一个结果；文件被永久删除后，旧会话不能再让迟到的 `complete` 重建文件。建议 `completed_file_id` 随文件删除级联删除已完成会话，并将“删除后迟到 complete 返回 404/410”的预期写进测试。（2026-12-26 数据库层完成：`completed_file_id` 唯一 + `ON DELETE CASCADE`；`db.test.ts` 验证重复完成链接拒绝、文件删除后会话级联、迟到更新 0 行；HTTP 迟到 complete 的 404/410 由 US 集成测试补证）
- [x] **DB-13 补全常用查询索引**：按会话令牌哈希查管理员；按 `upload_sessions(admin_id, status, expires_at)` 列待续传；按 `upload_parts(upload_id, part_index)`；按文件 `uploaded_at`、`category`、`folder_id`、`uploader_id`；标签名和 `file_tags` 双向查询；不要为每个请求临时建索引或一次读全表。（2026-12-26 完成；`db.test.ts` 断言 `information_schema.statistics` 中索引名、唯一性、列顺序）
- [x] **DB-14 保证空库和重复迁移正确**：`npm run db:migrate` 连续执行两次结果一致；迁移缺失或校验值不一致时启动失败；数据库地址、端口、库名、账号或密码错误时要能区分并清晰报错，不打印密码。（2026-12-26 完成；真实 CLI 连续两次：先应用 1 后跳过 1；`db.test.ts` 覆盖缺失/篡改/未知迁移与安全错误信息映射）
- [x] **DB-15 写数据模型验证**：检查实际 MySQL 中所有表是 InnoDB、字符集 utf8mb4；外键确为预期动作；空库无任何预置管理员、默认密码、示例文件；测试库与开发库隔离。（2026-12-26 完成；`db.test.ts` 验证 9 张表引擎/排序规则、18 个关键索引、空库零业务数据；测试库名必须 `_test` 后缀并清空）
- [x] **DB-GATE 门禁**：空库迁移通过；重复迁移通过；删除一条目录后文件保留且 `folder_id` 为空；删除上传会话后分块行消失；删除管理员后文件和上传人快照保留，未完成会话的数据库记录被清理。（2026-12-26 通过；证据见 `server/tests/db.test.ts` 的迁移幂等、目录外键、上传分块级联与管理员删除场景，`npm.cmd --workspace server test` 36 项全通过）

---

## C. 账号、初始化与会话（AUTH）

建议接口：`GET /api/setup/status`、`POST /api/setup/init`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`、`PATCH /api/auth/password`。路由名可以调整，但权限和语义必须一致。

- [x] **AUTH-01 实现密码哈希模块**：使用 Node.js `crypto.scrypt` 和每个密码独立随机盐，使用 `timingSafeEqual` 校验；保存算法参数、盐和派生值的自描述格式；所有哈希/校验异步执行，不保存、不返回、不记录明文密码。实现密码策略校验（建议最少 8 个字符并设合理上限，集中成常量）。（2026-12-26 完成；`server/src/services/password.ts` 导出 8–128 Unicode 码点的 `PASSWORD_POLICY`、`SCRYPT_PARAMETERS`（N=32768/r=8/p=1/keyLen=64/盐 16 字节/maxmem 64 MiB）、`PasswordPolicyError`、`validatePasswordPolicy` 与异步 `hashPassword`/`verifyPassword`；格式 `scrypt$N=32768,r=8,p=1,keyLen=64$<salt base64url>$<派生值 base64url>`，每次独立随机盐，验证使用 `timingSafeEqual`，损坏或参数不符的存储哈希返回 false，策略错误不回显密码。`server/tests/password.test.ts` 6 项覆盖策略边界与 Unicode、独立盐与自描述格式、独立生成的固定向量、错误/空白差异密码、损坏哈希、策略拒绝与并行哈希；全服务端 63 项通过、`npm run typecheck` 与 `npm run build` 通过。尚未接入初始化/登录 HTTP 接口。）
- [x] **AUTH-02 实现会话服务和 Cookie**：登录时生成高熵随机会话令牌，只把令牌哈希写入 `sessions`，原始令牌只放到 HttpOnly Cookie；设置 `SameSite=Lax`、`Path=/`、按 `COOKIE_SECURE` 设置 Secure；会话有效期先集中定为常量（建议 7 天），`last_seen_at` 可按节流更新；过期会话不能通过认证并定期清理。浏览器不在 localStorage/sessionStorage 保存登录凭据。（2026-12-26 完成；`server/src/services/session.ts` 定义 `SESSION_TTL_MS=7 天`、32 字节随机令牌（base64url 43 字符）和 SHA-256 十六进制摘要，`createSession` 仅写摘要与 UTC 时间，`findSessionByToken` 对未知/畸形/到期令牌返回 null，恰好到期即失效；`last_seen_at` 每 60 秒最多更新一次且不延长绝对过期时间；支持删除单令牌会话、撤销管理员全部会话、`deleteExpiredSessions` 到期清理和 `startSessionCleanup` 启动立即清理 + 每小时清理（并发合并、失败只记固定安全日志、`stop` 幂等并等待在途任务）。`server/src/services/session-cookie.ts` 固定 `medialattice_session` Cookie：`HttpOnly`、`SameSite=Lax`、`Path=/`、`Max-Age=604800`、`Secure` 只跟随 `COOKIE_SECURE`，提供设置/清除/解析；`app.ts` 启用 cookie-parser，`server.ts` 将清理任务交给优雅退出。`server/tests/session.test.ts` 10 项覆盖令牌随机与摘要、存储、到期边界、节流、撤销、到期清理、Cookie 属性/清除、解析、调度及失败；全量 73 项通过，根 `npm run typecheck`、`npm run build` 通过，真实 SIGINT/SIGTERM 启动后安全退出冒烟通过。尚未接入登录路由/认证中间件，后续 AUTH-03 起完成。）
- [x] **AUTH-03 实现认证中间件和角色守卫**：每次请求从 Cookie 找未过期会话，并关联当前仍存在且 `is_active=1` 的管理员；提供“必须登录”“必须 root”守卫；会话失效、账号停用、被删除统一返回 401，子管理员调用 root 接口返回 403；所有 `/api/files`、`/api/folders`、`/api/uploads`、`/api/admins` 等业务接口都挂守卫，公开接口白名单明确。（2026-12-26 完成；`server/src/middleware/auth.ts` 导出 `createAuthGuards`，每次请求从 `medialattice_session` Cookie 重新查库：仅存在且未过期会话、且管理员仍存在并 `is_active=1` 才写入最小 `req.auth`（id、username、displayName、role、sessionId、expiresAt），缺失/畸形/未知/过期/停用/已删除统一 401 `UNAUTHENTICATED`，子管理员过 root 守卫返回 403 `FORBIDDEN`，存储异常进入统一安全 500。`server/src/middleware/api-access.ts` 定义精确方法与路径的公开白名单（GET/HEAD `/api/setup/status`、POST `/api/setup/init`、POST `/api/auth/login`）与 `/api/admins` 前缀 root 强制；`createApiAccessGate` 挂载在 `/api` JSON 解析、业务路由之前，其余 `/api` 默认必须登录。`http-server.ts` 将真实连接池传入 `createApiAccessGate`；`startup.ts` 的 `startHttpServer` 注入签名改为 `(config, pool) => Promise<Server>`。`server/tests/auth.test.ts` 7 项覆盖身份上下文、root 守卫矩阵、401 一致性、停用/删除立即失效、白名单精确匹配、默认拒绝/root 前缀及异常不泄露；更新 `startup.test.ts` 验证真实启动的 `/api/not-there` 为 401。全量 87 项服务端测试通过，根 `npm run typecheck`、`npm run build` 通过；生产单进程冒烟 `.runtime/auth-smoke.mjs` 验证页面 200、受保护 `/api/files|folders|uploads|admins` 未登录 401、白名单接口到达 404（业务路由尚未实现）、跨站/缺失 Origin 仍先 403，退出后端口释放。尚未接入初始化/登录等业务路由，后续 AUTH-04。）
- [x] **AUTH-04 实现初始化状态接口**：未初始化时只返回“需要初始化”，不能泄露数据库或配置细节；已初始化后不能再初始化。前端根据它选择初始化页或登录页。（2026-12-26 完成；`server/src/services/setup.ts` 导出 `getSetupStatus(store)`，只查询 `admins.role = 'root'` 是否存在并返回严格 `{ initialized: boolean }`，不泄露配置、数据库或管理员资料；空库、仅子管理员、root 停用仍为已初始化均有测试。`server/src/routes/setup.ts` 提供公开只读 `GET /api/setup/status`（`api-access.ts` 精确白名单），`server/src/routes/api.ts` 聚合业务路由并由 `http-server.ts` 注入真实连接池。`server/tests/setup.test.ts` 6 项覆盖未初始化、仅 root 存在才为 true、仅一个字段、HEAD/查询串和 no-store、方法/路径变体仍要求认证、存储异常统一安全 500 以及真实启动入口已挂载；全量 93 项服务端测试通过，根 `npm run typecheck`、`npm run build` 通过；真实生产单进程冒烟中 `/api/setup/status` 返回 200 `{initialized:false}`，受保护 API 仍 401，当时尚未实现的 `/api/setup/init`、`/api/auth/login` 仍 404。初始化接口及其防重复初始化随后在 AUTH-05 接入并验证。）
- [x] **AUTH-05 实现 root 首次初始化**：用户名为固定 `root`，接收密码、确认密码和可选显示名称；服务端校验两项密码一致、策略通过；在一个事务内创建 root 并设 `is_active=1`。两个并发初始化请求只能成功一个，失败方得到明确已初始化错误。成功后可直接建立 root 会话并进入空资料库，不能预置默认密码或第二个 root。（2026-12-26 完成；`server/src/services/setup.ts` 的 `initializeRoot(store,{passwordHash,displayName,now?})` 先校验主键式输入，再在同一连接显式事务内 `INSERT` 唯一 `root`（`username='root'`, `role='root'`, `is_active=1`, 显示名默认 `root`、trim、1–100 个 Unicode 字符）并调用 `createSession(connection, adminId,{now})`；任一步失败整体回滚，`ER_DUP_ENTRY` 转为 `SetupAlreadyInitializedError`，数据库 `admins` 唯一约束/`root_guard` 兜底并发。`server/src/routes/setup.ts` 新增公开 `POST /api/setup/init`：已初始化先返回 409 `ALREADY_INITIALIZED`，请求体必须是 JSON 对象、password 为非空字符串且通过 AUTH-01 策略、confirmPassword 必须一致，displayName 可选（缺省/空白用 `root`，非字符串 400 `INVALID_DISPLAY_NAME`，超过 100 字符 400 `DISPLAY_NAME_TOO_LONG`）；scrypt 哈希在事务外计算，字段失败不写库。成功后写 201 `{admin:{id,username:'root',displayName,role:'root'}}`，原始令牌只通过 `Set-Cookie` 写入与 AUTH-02 同属性的 `HttpOnly`/`SameSite=Lax` Cookie（`Secure` 严格跟随 `COOKIE_SECURE`，`Max-Age=604800`），JSON 与库中不含原始令牌或明文密码。`server/src/routes/api.ts` 将 `cookieSecure/now` 传给 setup 路由，`server/src/http-server.ts` 传入 `config.cookieSecure`；`server/src/db/transaction.ts` 的 `withTransaction` 参数收窄为 `Pick<Pool,'getConnection'>` 以便注入式存储事务。`server/tests/setup-init.test.ts` 6 项覆盖完整校验矩阵/无写入、成功初始化与审计字段/哈希/会话摘要/过期/Cookie、已初始化重复请求 409、默认显示名与 Secure 开关、会话写入失败触发回滚且重试成功、两个真实并发 HTTP 请求恰好 `[201,409]` 且仅一条 root 与会话、真实 `startHttpServer` 入口及 `COOKIE_SECURE` 生效。全量 99 项服务端测试通过，根 `npm run typecheck`、`npm run build` 通过；更新后的 `.runtime/auth-smoke.mjs` 生产单进程冒烟验证：`POST /api/setup/init` 的 `{}` 请求经门禁到路由返回 400 `PASSWORD_REQUIRED`，状态仍 `{initialized:false}`，未登录 401、跨站/缺 Origin 先 403，既有白名单与安全头保持。尚未实现登录路由，后续 AUTH-06。）
- [x] **AUTH-06 实现登录**：用户名 + 密码登录；不存在的用户名和错误密码给出同一类失败提示；成功后更新 `last_login_at` 并建立会话。实现简单失败限制（建议按 IP+用户名，15 分钟内 5 次，返回 429 和可理解提示；成功后清除失败计数），阈值集中配置。（2026-12-26 完成；`server/src/services/login-rate-limit.ts` 定义可注入时钟的内存滑动窗口：`LOGIN_RATE_LIMIT_WINDOW_MS=15 分钟`、`LOGIN_RATE_LIMIT_MAX_FAILURES=5`、最多跟踪 10,000 个键，键为 `IP + 用户名 trim 后转小写`，提供 `check`/`recordFailure`/`reset`，过期清理与容量淘汰；`server/src/services/login.ts` 的 `authenticateAdmin(store, username, password, now?)` 对未知用户也执行惰性生成的 dummy scrypt 校验以拉平时序，验证成功后在同一 InnoDB 事务内用 `SELECT ... FOR UPDATE` 复核管理员仍存在、启用且哈希未变化，再更新 `last_login_at` 并创建 7 天数据库会话；`server/src/routes/auth.ts` 接管公开 `POST /api/auth/login`，非法输入 400 `INVALID_LOGIN_INPUT`（不执行 scrypt），不存在的用户/错误密码/停用账号统一 401 `INVALID_CREDENTIALS`“用户名或密码错误”，5 次失败后返回 429 `LOGIN_RATE_LIMITED`、`Retry-After` 与 `details.retryAfterSeconds`；成功 200 仅返回 `{admin:{id,username,displayName,role}}`，仅通过 Set-Cookie 写原始令牌，使用 AUTH-02 的 `HttpOnly`/`SameSite=Lax`/`Path=/` Cookie（Secure 跟随 `COOKIE_SECURE`）并清除该键失败计数；存储异常统一安全 500、不记录失败且不发 Cookie；`server/src/routes/api.ts` 挂载 auth 路由并转发选项。`server/tests/login.test.ts` 7 项覆盖成功登录与 `last_login_at`/会话哈希/真实 Cookie 复用、非法输入矩阵、未知用户/错密码/停用账号统一 401、5 次后 429/`Retry-After`/大小写空白键与 15 分钟边界、成功清零与窗口恢复、`COOKIE_SECURE`、存储异常脱敏；全量 106 项服务端测试通过（约 26.5 秒），根 `npm run typecheck`、`npm run build` 通过；更新 `.runtime/auth-smoke.mjs` 真实生产单进程冒烟验证：空登录 400、未知用户 401、连续失败不初始化库、缺/跨站 Origin 先 403、页面/受保护 401/setup 状态与端口释放。尚未实现退出与 `/api/auth/me`，后续 AUTH-07。）
- [x] **AUTH-07 实现退出和当前用户接口**：退出必须删除服务器端当前会话记录、清除 Cookie，之后旧 Cookie 立即失效；`/api/auth/me` 只返回 id、username、display_name、role 等前端所需信息，不返回密码哈希。其他标签页的会话在下次请求时被识别为失效。（2026-12-26 完成；`server/src/services/session.ts` 新增 `deleteSessionById(store, sessionId)`，拒绝非正整数 id，仅按主键删除一条会话并返回是否删除。`server/src/routes/auth.ts` 在认证路由内部用 `createAuthGuards` 挂 `requireAuth`：新增 `GET /api/auth/me` 只返回 `{admin:{id,username,displayName,role}}`；新增 `POST /api/auth/logout` 删除当前认证上下文的 `sessionId` 对应会话、用 `clearSessionCookie` 清除 Cookie（空值、`HttpOnly`、`SameSite=Lax`、`Path=/`、`Expires=1970-01-01`，`Secure` 跟随 `COOKIE_SECURE`）并返回 204；匿名 401，存储异常安全 500 且不误清 Cookie。未改动公开白名单。`server/tests/auth-session.test.ts` 6 项覆盖 me 最小字段与旧 Cookie 立即失效、同一管理员登录两次后登出只撤销当前会话、缺失/跨站 Origin 不撤销、`COOKIE_SECURE` 清除属性、删除失败保留会话且不泄密、按 id 删除与非法入参；全量 112 项服务端测试通过（约 33.4 秒），根 `npm run typecheck`、`npm run build` 通过；`.runtime/auth07-prod-smoke.mjs` 用真实生产服务与独立测试库验证：初始化后 me 200、logout 204 清 Cookie、旧 Cookie 401、重新登录可用，结束后清理测试库与临时目录。该任务完成时尚未实现修改密码，后续 AUTH-08 已完成。）
- [x] **AUTH-08 实现所有角色修改自己的密码**：接收当前密码、新密码、确认新密码；校验当前密码和新策略；更新哈希并撤销该账号全部旧会话；前端要求重新登录。root 修改密码不需要先重置 root；子管理员也能修改自己的密码。（2026-12-26 完成；新增 `server/src/services/password-change.ts` 的 `changeOwnPassword(store, adminId, currentPassword, newPassword)`：校验新密码策略与当前密码，scrypt 哈希在事务外计算，事务内用 `SELECT ... FOR UPDATE` 复核启用状态与哈希未被并发修改，再更新哈希并撤销该账号全部 sessions，返回撤销数；相同旧密码的两个并发改密只有一个成功，会话撤销失败时事务整体回滚。`server/src/routes/auth.ts` 新增需登录且受同源校验保护的 `PATCH /api/auth/password`：非对象 400 `INVALID_BODY`，缺当前密码 400 `CURRENT_PASSWORD_REQUIRED`，当前密码错误 400 `CURRENT_PASSWORD_INCORRECT`，新密码沿用 AUTH-01 密码策略错误码，确认密码缺失或不一致 400 `PASSWORD_MISMATCH`；成功 204 并按 `COOKIE_SECURE` 清除会话 Cookie，认证后被停用账号映射统一 401。`server/tests/password-change.test.ts` 8 项覆盖 root/子管理员成功改密后旧密码、该账号全部旧会话与旧 Cookie 立即失效、新密码可登录、不撤销其他管理员会话、输入校验无副作用、未登录 401/跨站或缺失 Origin 403、`COOKIE_SECURE` 清除属性、并发改密、会话撤销失败回滚、停用账号统一 401；全量 120 项服务端测试通过（约 34.9 秒），根 `npm run typecheck`、`npm run build` 通过；`.runtime/auth08-prod-smoke.mjs` 用真实生产服务与独立测试库验证：初始化与登录后，错误当前密码 400 `CURRENT_PASSWORD_INCORRECT`、正确改密 204 并清 Cookie、旧 Cookie 的 me 401、旧密码登录 401、新密码登录 200 且新会话的 me 200；结束后清理测试库与临时目录，真实开发库保持未初始化。前端改密后要求重新登录的界面流程随 AUTH-10～AUTH-12 接入。）
- [x] **AUTH-09 实现 root 密码本机维护命令**：`npm run reset:root-password` 只能在服务器本机使用，交互式读取并二次确认新密码（支持测试用 stdin，避免把密码放命令行参数）；重置 root 哈希、撤销 root 全部会话；不提供无认证 HTTP 后门。写清忘记密码时的使用步骤。（2026-12-26 完成；新增 `server/src/services/root-password-reset.ts` 的 `resetRootPassword(store, newPassword)`：重新校验密码策略，事务外用 scrypt 计算新哈希，事务中 `SELECT ... LIMIT 1 FOR UPDATE` 锁定 root 行、更新 `password_hash` 并删除该 root 的全部 `sessions`，不存在 root 时抛 `RootAdminNotFoundError`，删除会话失败整个事务回滚；返回 `{adminId, revokedSessions}`。新增 `server/src/cli/reset-root-password.ts` 与可测试入口 `runResetRootPasswordCli`：拒绝任何命令行参数（密码不能通过参数传入）；真实 TTY 用 readline 关闭回显与历史，非 TTY/管道（测试 stdin）逐行读取两次输入；二次确认不一致、弱密码、EOF 取消、无 root 或数据库/迁移错误均退出码 1 且不输出密码；成功只输出撤销数量；未增加任何 HTTP 路由。`server/tests/root-password-reset.test.ts` 9 项覆盖服务成功/仅撤销 root 会话/无 root/弱密码不写库/会话撤销失败回滚，CLI 确认不一致、弱密码、拒绝命令行参数、EOF 取消与无 root、真实子进程 stdin 成功并验证旧密码与旧会话失效。全量 `npm.cmd --workspace server test` **129 项通过（0 失败，约 39.6 秒）**，根 `npm.cmd run typecheck`、`npm.cmd run build` 通过。`.runtime/auth09-npm-smoke.mjs` 对独立测试库执行根 `npm run reset:root-password`（真实 npm 脚本链与管道 stdin）：退出 0、输出不含密码、root 新哈希可校验、旧哈希失效、2 个 root 会话全部撤销；真实开发库未受影响。README 已写明忘记 root 密码的本机恢复步骤。）
- [x] **AUTH-10 实现前端认证引导**：应用启动时先读取初始化状态和当前用户（加载完成前不闪现受保护内容）；未初始化只能到初始化页，已初始化未登录只能到登录页，已登录按角色进入资料库；任何 API 返回 401 都清空前端用户状态并回登录；刷新保持登录，退出清空状态。（2026-12-26 完成；新增 `web/src/api/client.ts` 同源 fetch 封装：统一 `ApiError`/JSON 错误结构、204 无响应体、网络错误安全提示、模块级 `onUnauthorized` 监听并在每个 HTTP 401 时先通知后抛错。新增 `web/src/api/auth.ts`：初始化状态、当前用户与退出的类型/运行时响应校验及请求函数。新增 `web/src/features/auth/AuthProvider.tsx`：启动时串行读取 `/api/setup/status`，仅初始化后读取 `/api/auth/me`；状态为 loading/error/uninitialized/anonymous/authenticated，StrictMode 取消保护，任何 API 401 清空已登录前端状态，`retryBoot` 可重试，`acceptAdmin` 供后续表单使用，`logout` 成功后清状态并仍由全局 401 监听兜底。新增 `AuthRoutes.tsx`：加载完成前只显示 `正在检查系统状态…` 加载屏，不挂载受保护页面；`/setup` 仅未初始化可达、`/login` 仅未登录可达、`/library` 仅已登录可达，已登录访问 `/login`、`/setup` 或未知路由回 `/library`，未初始化全部回 `/setup`，已初始化未登录回 `/login`。`web/src/App.tsx` 改用 BrowserRouter + AuthProvider + AuthRoutes；新增中文占位页 `SetupPage`、`LoginPage`、`LibraryPage`（显示当前管理员显示名与角色，提供带失败提示的退出按钮），全局样式补齐窄屏布局；初始化和登录表单不在本任务范围，由 AUTH-11 接入。`web/package.json` 新增 devDependency `@playwright/test@1.51.1`，尚未创建 `tests/e2e` 配置/用例，`test:e2e` 未接入。验证：`.runtime/auth10-ui-smoke.mjs` 用真实生产构建、独立 `medialattice_test` 与临时 `DATA_DIR`、Playwright Chromium（本机缓存 full Chromium 可执行文件）走通 11 项检查：共享 API 客户端 401 通知、加载态不闪资料库、未初始化 `/library`/`/login`/未知路由→`/setup`、浏览器上下文初始化后 `/library` 显示管理员与角色、已认证 `/login`/`/setup`/未知路由→`/library`、刷新保持登录、375px 资料库与登录页无横向溢出、匿名访问→`/login`、正常退出清 Cookie/状态且旧会话 401、服务端外部撤销会话后页面下一次 API 401 立即清状态并回 `/login`、无未捕获页面错误；结束后已清测试库/临时目录。全量 `npm.cmd test` **129 项服务端测试通过（0 失败，约 38.6 秒）**，根 `npm.cmd run typecheck`、`npm.cmd run build` 通过（web 构建 `index-BwZwVmH1.css` 3.84 kB、`index--uChkpvg.js` 272.58 kB）；真实浏览器截图仅留在忽略的 `.runtime`。）
- [x] **AUTH-11 实现初始化和登录界面**：初始化页包含密码、确认密码、可选显示名，明确说明“系统尚无管理员”；登录页包含用户名、密码、提交、加载中、失败提示；成功后自动进入资料库；所有提示为中文，不把密码回填到表单或写日志。（2026-12-26 完成；`web/src/api/auth.ts` 新增 `initializeRoot`、`loginAdmin` 及输入类型，沿用 `apiRequest` 同源 fetch、统一错误与响应结构校验。`web/src/pages/SetupPage.tsx` 改为真实非受控表单：说明“系统尚无管理员”和固定 root 用户名，字段密码（8–128 字符由服务端校验）、确认密码、可选显示名称；本地校验空密码与两次密码不一致，显示中文错误；服务端校验失败后清空密码与确认密码但保留显示名，不回填密码、不把密码放进 React 状态或日志；提交中禁用输入与按钮并显示“正在创建 root 管理员…”；成功 `acceptAdmin` 自动进入 `/library`；409 `ALREADY_INITIALIZED` 时调用 `retryBoot()`，陈旧标签页恢复最新认证状态。`web/src/pages/LoginPage.tsx` 改为用户名/密码表单：空值中文提示；统一展示服务端“用户名或密码错误”；`LOGIN_RATE_LIMITED` 的 `details.retryAfterSeconds` 以中文提示重试等待；失败只清空密码并保留用户名；提交中禁用并显示“正在登录…”；成功后 `acceptAdmin` 自动进入 `/library`。`web/src/styles/global.css` 补齐表单、错误/禁用/加载态样式与 420px 响应式调整。验证：根 `npm run typecheck`、`npm run build` 通过；`npm.cmd test` 129 项服务端测试全部通过；`.runtime/auth11-ui-smoke.mjs` 使用真实生产构建、独立测试库与临时 `DATA_DIR`、Chromium 的全流程 14 项 PASS：未初始化 `/library` → `/setup` 与三字段/说明；375px 无溢出；空密码/两次不一致提示；短密码服务端中文错误、清空密码但保留显示名；延迟初始化请求时按钮禁用与加载文案，成功自动进资料库且显示名/root 角色正确、Cookie 为 HttpOnly 与 SameSite=Lax；陈旧 setup 标签页 409 后重读状态去 `/login`；刷新保持；退出清 Cookie 回 `/login`；登录页 375px 无溢出；登录空值/未知用户/错密码中文统一提示并清密码；延迟登录时加载禁用并自动进入资料库；刷新保持且 localStorage/sessionStorage 为空；无未捕获页面错误，提交过的密码不出现在服务日志或浏览器 console。脚本结束已清理测试库与临时目录。截图只留 `.runtime`，不入库。`tests/e2e` 正式配置与自动化用例仍由 AUTH-12 完成。）
- [x] **AUTH-12 编写认证测试**：未初始化不能访问资料库；并发初始化一个成功一个失败；root 可登录；无默认账号；错误密码和不存在用户提示一致；连续失败触发限制；退出后旧 Cookie 401；刷新或重启服务后会话仍有效（未过期）；停用/删除/改密后的旧会话立即 401。（2026-12-28 完成；新增官方 `tests/e2e/playwright.config.ts`、`tests/e2e/auth-runtime.ts`、`tests/e2e/auth.spec.ts`、`tests/e2e/package.json`，从 `tests/e2e/.gitkeep` 改为真实用例。runtime 独立读取根 `.env`、直连隔离 `medialattice_test`、启动编译后的迁移 CLI 与生产服务，使用随机回环端口与临时 `DATA_DIR`，结束后清理；规避了 Playwright 1.51.1 在 Node.js 24 下导入 `server/dist` 时卡在 "Verifying..." 的兼容问题，Chromium 通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 或本机 full Chromium 缓存路径定位。9 项测试覆盖：空库无默认账号且未初始化只能去 `/setup`、两个真实并发 `POST /api/setup/init` 一成功一 409 且只有一个 root/会话、真实浏览器初始化→退出→未知用户/错密码统一中文错误→登录→刷新保持且 storage 为空→退出清除 Cookie、4 次失败后成功清零计数而连续 5 次失败后第 6 次返回 429 与 `Retry-After`（同 `details.retryAfterSeconds`）、多会话退出只撤销当前、刷新与服务重启后未过期会话仍有效且过期会话回登录、修改密码后旧密码/全部旧会话/旧 Cookie 立即 401、停用/删除子管理员后旧会话立即 401 且重新启用可登录、真实 `npm run reset:root-password` 撤销 root 全部会话但保留子管理员会话且不回显密码。实际运行 `npm.cmd run test:e2e`（先构建）9 项全部通过，约 52.2 秒；全量 `npm.cmd test` 129 项通过；根 typecheck/build 通过）
- [x] **AUTH-GATE 门禁**：从空数据库完整走通“打开 → 初始化 → 登录 → 刷新仍登录 → 退出 → 再登录”，并验证所有旧会话撤销场景。（2026-12-28 通过；官方 Playwright 用例 `AUTH-GATE: 空库真浏览器初始化、退出、统一凭据错误、登录、刷新保持会话` 从空库真实浏览器走通初始化、退出、统一凭据错误、登录、刷新保持；同套件还通过并发初始化、限流、多会话退出、过期/服务重启会话、改密与停用/删除后旧会话立即 401、root 本机重置等 8 项；`npm.cmd run test:e2e` 9/9 通过，约 52.2 秒，服务端 129 项、typecheck、build 通过）

---

## D. 子管理员管理与个人密码（ADM）

建议接口：`GET /api/admins`、`POST /api/admins`、`PATCH /api/admins/:id/status`、`POST /api/admins/:id/reset-password`、`DELETE /api/admins/:id`，全部只允许 root（个人改密接口除外）。

- [x] **ADM-01 实现管理员列表接口**：仅 root；返回 root 行和全部子管理员的 id、username、display_name、role、is_active、created_at、last_login_at（最近登录可为空表示从未登录）；绝不返回 `password_hash`、token 或内部密钥；排序稳定。（2026-12-28 完成；新增 `server/src/services/admin-list.ts`：`AdminListItem` 固定白名单返回 `id`、`username`、`displayName`、`role`、`isActive`、`createdAt`、`lastLoginAt`（UTC ISO，`lastLoginAt` 可为 `null`）；SQL 只选择展示所需列，按“root 在前、其后 id 升序”稳定排序，映射层忽略额外敏感列。新增 `server/src/routes/admins.ts` 的 `GET /api/admins`，路由自身挂 `requireRoot` 并返回 `{ admins }`；`server/src/routes/api.ts` 已挂载，`/api/admins` 全局 root 门禁继续生效。`server/tests/admin-list.test.ts` 4 项覆盖 root 与全部子管理员（含停用账号）、字段与空最近登录、排序稳定、不泄露密码哈希或令牌、匿名 401/子管理员 403/root 200、无全局门禁时路由守卫仍生效、服务查询不选择也不透传敏感列。全量 `npm.cmd test` 133 项通过（0 失败，约 40.3 秒），根 `npm run typecheck`、`npm run build` 通过；`.runtime/adm01-prod-smoke.mjs` 用生产构建与独立测试库验证 root 200 列表、匿名 401、子管理员 403 且无账号泄漏。前端管理员页面尚未接入。）
- [x] **ADM-02 实现添加子管理员接口**：仅 root 可调用；接收用户名、显示名称、初始密码；校验非空、用户名唯一、密码策略，不能指定 role=root；服务端固定创建 `role='subadmin'`、`is_active=1`；重复用户名和并发创建要有明确的 409 或校验错误。（2026-12-28 完成；新增 `server/src/services/admin-create.ts` 的 `createSubadmin`：用户名/显示名称 trim 后校验非空与 64/100 个 Unicode 字符上限，复用 scrypt 密码策略并先校验再哈希，SQL 显式固定 `role='subadmin'`、`is_active=1`、`created_at` UTC，唯一约束冲突捕获 `ER_DUP_ENTRY` 映射为 `AdminUsernameTakenError`，不覆盖已有账号，返回固定白名单字段。`server/src/routes/admins.ts` 新增 `POST /api/admins` 并自身挂 `requireRoot`：仅接受 `username`、`displayName`、`password`，拒绝 `role`（含 root）及任意其他字段以防 mass assignment；数组/非对象请求体返回 `INVALID_BODY`；按字段返回中文校验错误、密码策略错误沿用 `PasswordPolicyError`，重复用户名返回 409 `USERNAME_TAKEN`；成功返回 201 `{ admin }`，不返回哈希或密码。`server/tests/admin-create.test.ts` 6 项覆盖真实 MySQL 测试库上的成功创建/哈希/新账号登录、仅 root（匿名 401、子管理员 403）且拒绝时不插入、非空与长度边界及密码策略、拒绝 role 和额外字段、大小写不敏感重名（含 root）409 不覆盖、两个并发同名创建只成功一个。全量 `npm.cmd test` 139 项通过（0 失败，约 43.7 秒），根 `npm run typecheck`、`npm run build` 通过；`.runtime/adm02-prod-smoke.mjs` 用生产构建与独立测试库验证匿名 401、跨站 Origin 403 不插入、root 201 安全字段、数据库 scrypt 哈希与固定角色/状态、大小写重名 409、新子管理员可登录且 POST /api/admins 为 403、列表反映新账号。前端管理员页面尚未接入。）
- [x] **ADM-03 实现停用/启用和重置密码**：仅 root、只能针对子管理员；停用立即删除该账号全部会话，启用不恢复旧会话；重置密码只保存新哈希并撤销目标账号全部会话；目标不存在或为 root 时明确拒绝；不接受修改密码哈希或 role 的请求字段。（2026-12-28 完成；新增 `server/src/services/admin-management.ts`：`setSubadminActive` 与 `resetSubadminPassword` 在事务中用 `SELECT ... FOR UPDATE` 锁定目标，不存在抛 `AdminNotFoundError`、目标为 root 抛 `RootAdminProtectedError`，只接受子管理员；停用更新 `is_active=0` 并撤销该账号全部会话，启用更新为 1 且清除残留会话但不恢复旧会话、重复启用不影响现有新会话；重置先在事务外校验密码策略并计算 scrypt 哈希，再更新 `password_hash` 并撤销目标全部会话，不改变角色或启用状态。`server/src/routes/admins.ts` 新增仅 root 且路由自身挂 `requireRoot` 的 `PATCH /api/admins/:id/status`（只接受布尔 `isActive`，成功 200 `{admin, revokedSessions}`）与 `POST /api/admins/:id/reset-password`（只接受 `newPassword`、`confirmPassword`，成功 204 空体）；拒绝 `role`、`passwordHash` 等额外字段，ID 仅接受规范正整数，不存在 404 `ADMIN_NOT_FOUND`、root 目标 403 `ROOT_ADMIN_PROTECTED`、畸形 ID 400 `INVALID_ADMIN_ID`，不返回密码或哈希。`server/tests/admin-management.test.ts` 7 项覆盖停用立即撤销全部会话并阻止登录、启用不恢复旧会话、重置仅改目标哈希并撤销目标全部会话、仅 root 与无副作用的 401/403、不存在/root/畸形 ID、严格字段校验、并发停用与登录最终无可用会话、会话撤销失败时整体回滚。全量 `npm.cmd test` 146 项通过（0 失败，约 59.8 秒），根 `npm run typecheck`、`npm run build` 通过；`.runtime/adm03-prod-smoke.mjs` 用生产构建与独立测试库验证匿名 401、子管理员 403、跨站 Origin 403 均无副作用，root 目标 403、不存在 404、畸形 ID 400、字段校验，停用后旧 Cookie 与旧密码登录失效、启用后旧会话仍失效而新登录成功、重置后旧 Cookie 与旧密码失效且新密码可登录、root 会话保持与数据库结果，12 项 PASS。前端管理员页面尚未接入。）
- [x] **ADM-04 实现删除子管理员及数据衔接**：二次确认由前端负责；后端在一个事务里删除账号；其已完成文件保留，`files.uploader_id` 自动置空而 `uploader_name` 快照不变；其未完成上传的会话、分块记录与磁盘临时分块被清理；目录保留。磁盘清理失败时记录待清理项/启动清理兜底，但请求返回后不能仍能访问该账号会话。（2026-12-28 完成；新增 `server/src/storage/chunk-cleanup.ts`：`removeChunkDirectories` 按规范 UUID 校验并尽力删除 `DATA_DIR/chunks` 下的真实目录（拒绝符号链接和越界路径），返回 `{ removed, failed }`；`cleanupOrphanChunkDirectories` 只清理不被任何 `upload_sessions` 引用的 UUID 目录，保留未知文件/链接与引用目录，失败留给下次启动重试。新增 `server/src/services/admin-delete.ts`：`deleteSubadmin` 在一个事务中 `SELECT ... FOR UPDATE` 锁定目标，不存在抛 `AdminNotFoundError`、root 抛 `RootAdminProtectedError`，收集目标 `upload_sessions.id` 后删除管理员；外键级联清理 `sessions`、`upload_sessions`、`upload_parts`，保留已完成 `files` 并置空 `uploader_id`、保留 `uploader_name` 快照，目录保留并只清空 `created_by`；提交后返回 `deletedAdminId` 与仅内部使用的 `uploadIds`。`server/src/routes/admins.ts` 新增仅 root 的 `DELETE /api/admins/:id`（成功 204 空体），失败映射沿用 `ADMIN_NOT_FOUND`（404）、`ROOT_ADMIN_PROTECTED`（403）、`INVALID_ADMIN_ID`（400）；数据库提交后调用注入的 `chunkCleanup`，磁盘清理失败只写安全日志，不撤销删除、不影响 204，残留目录由下次启动孤儿清理兜底。`server/src/routes/api.ts` 与 `http-server.ts` 传入 `dataDir`，`startup.ts` 在迁移后、监听前执行孤儿清理（`cleanupOrphanChunks` 可注入），失败不阻止启动。`server/tests/admin-delete.test.ts` 6 项覆盖保留文件/目录与上传人快照并清空 ID、会话与上传记录/分块磁盘级联清理、仅 root 与 401/403 无副作用、root/不存在/畸形 ID、清理与启动孤儿兜底、删除事务失败回滚、启动顺序；全量 `npm.cmd test` **152 项通过、0 失败（约 53.9 秒）**，根 `npm run typecheck`、`npm run build` 通过；`.runtime/adm04-prod-smoke.mjs` 用生产构建 + 独立测试库验证初始化、添加、删除子管理员、匿名 401、子管理员 403、root 目标 403、删除 204、文件/目录/上传人快照保留、`uploader_id` 置空、旧会话与旧登录 401、重启后 root 会话保持与启动孤儿清理，5 项 PASS。前端管理员页面尚未接入，未新增 e2e 用例。）
- [x] **ADM-05 实现 root 不可变保护**：root 不能被停用、不能被删除、不能通过管理员管理接口被重置；这些操作在后端一律拒绝，而不只是前端隐藏；不能新增第二个 root；只有 root 可管理账号，子管理员直接调用所有 `/api/admins*` 都返回 403。（2026-12-28 完成；保护规则已由 ADM-02～ADM-04 的服务层/路由/数据库约束落地，本次未改生产代码，新增 `server/tests/root-protection.test.ts` 5 项回归覆盖：root 的停用/启用/重置/删除均 403 `ROOT_ADMIN_PROTECTED`、畸形与越界 ID 400、行/密码/会话不变，直接调用服务也抛 `RootAdminProtectedError`，数据库约束拒绝第二个 root 行与提升子管理员为 root，创建接口拒收 role/额外字段并用 root 重名冲突 409，子管理员访问全部 `/api/admins*` 变体均为 403 `FORBIDDEN` 且无副作用。服务端定向 5 项通过；全量 `npm.cmd test` **157 项通过、0 失败、0 跳过（约 53.8 秒）**；根 `npm run typecheck`、`npm run build` 通过；`.runtime/adm05-prod-smoke.mjs` 用生产构建 + 独立测试库验证上述四类结果，4 项 PASS。前端管理员页面与 ADM-06 路由尚未接入。）
- [x] **ADM-06 实现管理员页面路由和导航**：只有 root 在侧栏看到“管理员”；子管理员直接输入 `/admin` 得到无权限页面或回到资料库，不能看到任何账号数据；未登录会被送到登录页；服务端仍独立校验权限。（2026-12-28 完成；新增 `web/src/components/AppShell.tsx`：保留认证头部与退出，新增按角色渲染的共享侧栏，只有 `admin.role === "root"` 才出现“管理员”链接，`library` 始终可见；`web/src/pages/AdminPage.tsx` 为 root 专属占位页，`web/src/pages/ForbiddenPage.tsx` 为无权限页。`web/src/features/auth/AuthRoutes.tsx` 新增 `/admin` 路由和 `RootGate`：未登录由 `AuthGate` 送到 `/login`，子管理员只渲染无权限页且不渲染管理员内容，未知路径沿用原回退。`web/src/pages/LibraryPage.tsx` 改用共享 AppShell，`web/src/styles/global.css` 增加桌面双栏与 ≤760px 单列/可换行导航的响应式样式。新增 `tests/e2e/admin-navigation.spec.ts` 2 项：未登录直达 `/admin` 被送到登录页，root 侧栏可见“资料库/管理员”并可进入管理员页、刷新保持、375px 无横向溢出；子管理员侧栏无“管理员”、直达 `/admin` 只见无权限页且页面未发出任何 `/api/admins` 请求，在页面内直接 fetch `/api/admins` 仍返回 403，可返回资料库。全量 `npm.cmd run test:e2e` **11 项通过**（新增 2 项 + 原认证 9 项），全量 `npm.cmd test` **157 项通过、0 失败**，`npm run typecheck`、`npm run build` 通过；管理员列表与账号操作仍待 ADM-07/08。）
- [ ] **ADM-07 实现管理员页面**：用清晰表格/列表展示子管理员用户名、显示名称、状态、创建时间、最近登录；提供添加、停用、启用、重置密码、删除入口；每个操作有加载中、成功、失败和空状态提示；数字和日期按本地可读格式显示。
- [ ] **ADM-08 完成破坏性操作和表单体验**：删除子管理员和重置密码使用明确确认，说明文件会保留、账号将不能登录等后果；初始密码由 root 自行告知，不生成或显示日志中的密码；表单错误定位到字段，提交中防止重复提交；窄屏下表格不撑破页面。
- [ ] **ADM-09 在账号菜单实现修改自己的密码**：所有角色都可用；输入当前密码、新密码、确认；错误提示明确；成功后回登录页并用新密码登录；不要放在只有 root 能看到的管理员页面里而漏掉子管理员。
- [ ] **ADM-10 编写管理员与权限测试**：覆盖添加重复用户名、空字段、过短密码；停用后不能登录且旧会话立即失效；重新启用后可以登录；重置后旧密码失败、旧会话失效；删除后文件仍在且上传人显示快照、待续传列表不再出现该账号任务、磁盘临时分块被清；子管理员调用管理接口 403 且不能给自己提权。
- [ ] **ADM-GATE 门禁**：root 一个人也能用，不强制创建子管理员；创建一个测试子管理员后可登录管理文件且看不到管理员入口；完成上述所有账号操作后数据库和磁盘状态符合需求 3.3、5.3。

---

## E. 归档领域与归档接口（ARCH）

目标：完成系统类型、目录、标签和文件资料编辑的服务端能力。上传完成前的批次归档信息保存可先放到 G 的完成流程里实现，但接口校验在这里定好。

- [ ] **ARCH-01 建立系统类型分类规则**：定义八个类型：图片、视频、音频、PDF、Word、Excel、文本、其他。按小写扩展名统一判断；图片含 JPG/JPEG/PNG/GIF/WebP/BMP/SVG；视频含 MP4/WebM 等常见格式；音频含 MP3/WAV/OGG/M4A 等常见格式；Word 含 DOCX/DOC；Excel 含 XLSX/XLS/CSV；文本含 TXT/MD/LOG/JSON/HTML 等纯文本类；PPT/PPTX/压缩包/未知类型归其他。未知 MIME 或伪造 MIME 不改变分类，所有文件都允许上传。
- [ ] **ARCH-02 建立可复用的命名和 MIME 工具**：从原始文件名安全取 basename，拒绝 NUL/控制字符或超长名字；下载名保留中文、空格、特殊字符，响应头生成另做转义（见 DL）。服务端发送的 `Content-Type` 用扩展名到安全 MIME 的白名单映射，不直接信任客户端 MIME；没有映射时用 `application/octet-stream`。
- [ ] **ARCH-03 实现系统存储名和防路径穿越工具**：`storage_key` 由服务端随机生成，不使用原始文件名；分块只由 uploadId 和整数索引拼路径；所有落盘路径都验证解析后仍在对应根目录下；拒绝 `..`、绝对路径、盘符、编码绕过和符号链接越界；集中封装 `uploads/`、`chunks/`、临时目录路径。
- [ ] **ARCH-04 实现归档目录 API**：列出、新建、重命名、删除一级目录，所有登录管理员均可用；名称 trim 后不能为空、不能重名、长度有上限；“未归档”是系统视图，禁止创建或重命名为保留名；重名返回 409；删除目录只解除文件关联，文件回到未归档，不删除文件，也不删除其他目录。
- [ ] **ARCH-05 实现标签规范化与关联**：标签名 trim、去重、非空，长度和每文件数量上限集中成常量；对文件设置标签时事务内按名称查找或创建标签并重建 `file_tags`；移除标签只解除当前文件关联；确保并发/重复提交不会产生重复标签或重复关联。可选实现无引用标签清理，但不得导致其他文件的标签消失。
- [ ] **ARCH-06 实现文件详情与编辑接口**：`GET /api/files/:id` 返回标题、描述、原始名、大小、类型、格式、上传人、上传时间、目录、标签等完整资料；`PATCH /api/files/:id` 仅允许修改标题、描述、目录、标签，使用允许字段白名单。标题 trim 后非空；描述可选；`folderId` 可为 `null` 或必须存在；未知/已删目录明确报错；原始名、大小、校验值、存储路径、上传人不可由该接口改动。成功返回最新文件资料，所有管理员可编辑。
- [ ] **ARCH-07 统一文件 DTO**：列表、详情、上传完成、删除返回的数据结构一致；前端需要的类型标签、目录对象、标签数组一次返回；不把 `storage_key`、绝对路径、密码哈希和内部上传字段暴露给前端；空描述/空目录/空标签用稳定格式表示。
- [ ] **ARCH-08 编写归档接口测试**：目录增删改查、空名、重名、保留名、删除目录后文件未归档；标签去重、添加、移除、共享标签不误删；编辑标题/描述/目录/标签后刷新仍在；非法字段被忽略或拒绝；目录不存在失败；两个目录同名不会互相覆盖。确认数据库分类字段与规则表一致。
- [ ] **ARCH-GATE 门禁**：通过接口能把一个已有文件改成新的标题、描述、目录和多个标签，能新建/重命名/删除目录且删除目录后文件仍在；查询数据库与刷新页面结果一致。

---

## F. 资料库查询 API 与页面（LIB）

目标：已登录用户能在一个单页资料库中浏览、搜索、筛选、排序，并能从界面编辑归档信息。视觉风格可自定，但信息与操作必须齐全。

- [ ] **LIB-01 实现文件列表 API**：`GET /api/files` 支持 `q`、`category`、`folderId`（含“未归档”筛选）、`sort`（`uploadedAt`/`title`/`size`）、`order`（`asc`/`desc`）、`page`、`pageSize`；默认全部文件、按上传时间倒序；`pageSize` 设合理默认和上限；返回 `items`、`total`、`page`、`pageSize`、`totalPages`。只返回未删除文件。
- [ ] **LIB-02 实现搜索**：匹配标题、原始文件名、描述和标签名；`q` 为空返回全部；转义 `%`、`_`、`\` 等 LIKE 通配符，避免用户输入意外变成通配符；多表查询用 EXISTS/去重防止一个多标签文件重复出现；搜索与类型、目录筛选是 AND 关系，文件内多个匹配字段是 OR 关系。
- [ ] **LIB-03 实现筛选、排序和分页**：类型筛选只接受八种合法值；目录筛选校验 id，并支持 `unfiled`/空目录筛选；排序字段白名单映射到 SQL，不拼接用户输入；分页和计数在 MySQL 查询中完成；同时间戳用 id 作为第二排序键保证翻页不重不漏；不一次加载所有文件、原图或视频。
- [ ] **LIB-04 优化列表响应**：文件卡片所需字段和标签批量取回，避免每文件一条查询的 N+1；确认聚合标签后分页数量不受标签数影响；常用查询字段有索引；构造含多标签、同名、不同类型、不同目录、相同上传时间的测试数据验证结果数、排序、翻页均正确。
- [ ] **LIB-05 建立前端 API 客户端和单页应用外壳**：封装同源 `fetch`、JSON 解析、统一错误结构和查询参数；用 React Router 组织初始化、登录、资料库、管理员路由；登录后默认进入“全部文件”；侧栏包括全部文件、八种类型、自定义目录、未归档、管理员（仅 root）；显示 MediaLattice 品牌、当前用户和退出/改密菜单；提供当前页高亮和 404 页面。
- [ ] **LIB-06 实现资料库卡片网格**：响应式卡片显示缩略图或类型图标、标题、格式、大小、上传时间、归档目录；图片可用受保护的预览地址显示缩略图并使用懒加载，其他类型用 lucide-react 类型图标，不能把视频整段当缩略图加载；长标题截断但可用 title/详情查看；卡片提供打开预览及编辑、下载、删除入口，保证不只预览里才能删除。
- [ ] **LIB-07 实现搜索、筛选、排序工具栏**：搜索框（可做 250–400ms 防抖、清空按钮）、类型/目录下拉或与侧栏联动、排序字段与升/降序；结果数量可见；条件变化后回到第一页；过滤条件组合使用正确；把条件放在前端状态（也可同步 URL 参数）并在刷新/后退时合理恢复。
- [ ] **LIB-08 实现加载、空、错误和分页状态**：首次加载骨架或加载提示；无文件时提示去上传；有文件但无结果时提示调整条件并可清空；加载失败显示原因和重试；分页用上一页/下一页或页码，不一次性加载全部；翻页后保持筛选条件；加载新页时卡片列表不闪烁丢失，已经滚动的页面不乱跳。
- [ ] **LIB-09 实现目录管理界面**：侧栏显示自定义目录和未归档；提供新建目录、重命名、删除入口；删除目录确认时说明“只解除关联，不会删除文件”，完成后刷新列表和侧栏；重名/空名/保留名有明确反馈；目录很多时侧栏可滚动，不挤压主内容。
- [ ] **LIB-10 实现文件归档编辑界面**：从卡片菜单和预览弹层都能打开同一套编辑表单；可改标题、描述（文本域）、目录（下拉含未归档）、标签（可添加多个、删除单个，建议做成标签片而非要求逗号分隔）；自动保存上传人、时间、原文件名只读展示；提交中禁用、成功刷新卡片和预览信息、失败保留输入并说明原因；取消关闭不保存。
- [ ] **LIB-11 维护资料库刷新一致性**：上传完成、编辑归档、删除文件、删除目录、切换筛选后重新获取对应页和总数；删除最后一条时回退到有效页或空状态；预览打开时编辑成功同步标题/标签/目录/描述；不要用本地旧数据覆盖服务器新数据；任何接口失败都有非静默的错误反馈。
- [ ] **LIB-12 编写列表与界面测试**：分别验证搜索标题、原名、描述、标签；类型和目录联合筛选；三种排序各自升降序；分页无重漏；空结果和失败重试；编辑后重新加载仍在；在浏览器实际点击完成新建/重命名/删除目录和文件归档。确保中文内容和大文件大小显示正常。
- [ ] **LIB-GATE 门禁**：能不用开发者工具，只通过页面浏览和找到测试文件；搜索结果数、卡片内容、侧栏选择与实际数据一致；所有归档修改在刷新页面和服务重启后仍在。

---

## G. 分块上传服务端（US）

目标：严格按照需求第 6 节实现服务端协议。**先做服务端和自动化测试，再做浏览器上传队列**，这样前端面对的是确定的状态机。所有 `/api/uploads*` 都要求登录，并且只允许当前账号访问自己的上传会话。

- [ ] **US-01 定义并实现上传指纹**：客户端发送/服务端规范化原始文件名、文件大小、最后修改时间、文件开头和结尾各最多 64 KiB 的 SHA-256；按固定、可测试的字节拼接/JSON 数组格式生成最终指纹。小文件的头尾都取整个文件，0 字节文件的摘要定义为空内容的 SHA-256；文件名规范化规则和前端完全一致，MIME 不参与指纹。写一对固定测试向量，禁止前端和后端各自发明格式。
- [ ] **US-02 实现初始化/恢复上传**：`POST /api/uploads/init` 校验原始名、大小（非负整数且不超过 `MAX_UPLOAD_BYTES`）、MIME/最后修改时间/头尾摘要格式、可选归档信息；不读取客户端指定的 chunkSize。服务端用当前配置决定 `chunkSize`、`ceil(size/chunkSize)` 的 `totalChunks`（0 字节文件为 0 块），创建 uuid/随机 uploadId 并保存 TTL。返回 `uploadId`、`chunkSize`、`totalChunks`、升序 `uploadedParts`、`resumed`、指纹和过期时间等前端所需字段。
- [ ] **US-03 保证初始化匹配规则**：仅匹配“当前管理员 + 相同指纹 + status=pending + 未过期”的会话；已过期会话先按过期处理，再允许新任务；已完成为 completed 的旧文件不匹配，同名再传创建新记录，即使内容相同也不秒传不覆盖。并发的两个相同 init 返回同一个 uploadId（数据库唯一约束兜底，不能产生两条 pending）。恢复已有会话不覆盖原归档信息。
- [ ] **US-04 实现待续传列表和单个会话查询**：`GET /api/uploads?status=pending` 只返回当前管理员、未过期、pending 的摘要（uploadId、原名、大小、已确认字节/块、分块数、TTL/过期时间、指纹等）；`GET /api/uploads/:id` 返回状态、已收块索引、chunkSize、totalChunks、expiresAt；查询他人的会话一律 404（不泄露是否存在）；已过期按约定的 410/不可续传语义处理；completed 会话不能出现在 pending 列表。
- [ ] **US-05 实现原始分块上传入口**：`PUT /api/uploads/:id/parts/:index` 只接收原始二进制请求体；严格解析十进制非负整数索引，拒绝 `-1`、小数、指数、前导符号、越界或未规范化形式；校验会话归属、状态、过期、索引 `< totalChunks`；期望块大小为除最后一块外 `chunkSize`，最后一块为 `size - index*chunkSize`。校验请求头中的块 SHA-256 格式；请求体按流读取到临时文件，限制实际字节数，不能仅相信 Content-Length，也不能把超大请求无上限读入内存。
- [ ] **US-06 实现分块校验和确认**：流式计算分块 SHA-256，实际长度与摘要都匹配后才认可；不一致返回明确错误，删除临时文件，不写 `upload_parts`、不累计进度；成功后将临时文件原子改名为该上传的正式分块，并在数据库中记录 part 行；同一块重复发送时，已有记录且内容一致返回成功但不重复累计/复制，内容不一致则拒绝且保留原确认记录；只有成功收到新块才刷新会话 `updated_at` 与 `expires_at`。错误响应不要包含服务器路径。
- [ ] **US-07 处理上传并发和取消竞态**：使用单进程内的按 uploadId 互斥/锁（必要时配合数据库行锁）串行化同一上传的最终写入、完成、取消和清理；流式接收阶段不长时间持锁；取消提交后，在途请求最后写分块时必须重新确认会话仍存在且 pending，否则拒绝并删除自己的临时文件；不能因并发出现两块覆盖同一索引、进度超 100%、孤立正式分块目录或数据库记录与文件不一致。单进程方案满足本轮部署，但注释说明边界。
- [ ] **US-08 实现合并前的完整性检查**：`POST /api/uploads/:id/complete` 先确认归属和状态；用 `upload_parts` 对照 `0..totalChunks-1` 找出缺失块，缺任一块返回 409 和缺失索引列表（0 块文件可完成）；核对每块行的大小记录和磁盘正式分块存在；不满足时不得进入合并或创建文件；已完成会话直接走幂等返回，取消/已过期会话按 404/409/410 合理拒绝。
- [ ] **US-09 实现流式合并与原子落盘**：按索引顺序流式读取分块到同文件系统临时目标，同时用 crypto 流计算完整 SHA-256 和累计字节数；不得把大文件整体读入内存；完成后核对总字节数等于 `declared_size`，检查文件 SHA-256 可记录；成功后原子重命名到正式 `uploads/` 安全存储名；失败或中断时删除临时目标、保留会话 pending 和已收分块以便重试。
- [ ] **US-10 实现完成事务和幂等**：在会话行锁（`SELECT ... FOR UPDATE`）和唯一约束下，把正式文件、标签关联、目录、上传人快照、标题（默认原文件名）、大小、扩展名、类型、MIME、SHA-256、上传时间和会话 completed 状态一起提交；只有提交成功才返回文件资料；重复或并发 complete 只生成一条 files 记录并返回同一结果。若目录/标签在上传期间被改，按预定义规则处理（被删目录置空，标签规则一致），不能产生半条记录。
- [ ] **US-11 处理完成各阶段的失败**：数据库更新失败、摘要/大小校验失败、磁盘写入失败时回滚事务并删掉已落盘的正式候选文件，不留下前端可访问的“已完成”坏记录；写入正式文件到事务提交之间如果进程崩溃，启动时的孤儿清理要能识别并清理无数据库引用的上传物（见 OPS）；成功提交后清理分块目录，清理失败不影响成功响应但要有重试/启动兜底。
- [ ] **US-12 实现取消上传**：`DELETE /api/uploads/:id` 只允许会话拥有者取消 pending 会话；确认步骤在前端；服务器在事务与锁中删除会话（级联删除 parts 行），并清理该 uploadId 的磁盘临时分块；对 completed 会话返回 409 不能取消；已取消/不存在按约定返回；在途请求与取消的竞争见 US-07；不影响同一账号或其他账号的其他上传。
- [ ] **US-13 实现过期时间和清理触发**：每个成功新分块刷新 expiresAt；超时未活动会话不能继续 init 匹配、上传、取消或 complete；过期路径统一给出明确错误码/中文原因提示用户重新上传；提供可被启动和定时任务调用的过期清理入口，条件包括 status=pending 且 expires_at 到期（见 OPS-02），不得清理已完成文件。
- [ ] **US-14 编写上传服务端协议测试**：覆盖空文件、1 块、正好整块、多块、最后一块较短、超单文件上限、非法索引/方法/归属、块长度和 SHA 错误、重复同块、重复冲突块、乱序上传、缺失块 409、全部块齐后完成、整体 SHA 正确、并发/重复 complete 只建一条、取消后旧请求失效、过期会话 410、初始化幂等和同名新上传。断言已确认字节只随成功块增长且最终文件字节与上传源一致。
- [ ] **US-GATE 门禁**：只用接口测试就能从 init 分块传到完整文件并出现在 `files`；中途取消、过期、服务重启、缺块和并发完成均符合需求 6.3–6.7；数据库、`uploads/`、`chunks/` 三者一致，没有把用户输入用于磁盘路径。

---

## H. 浏览器上传队列与断点续传（UC）

目标：在资料库页做出稳定、可暂停、可恢复、可取消的多文件上传。所有文件都走分块流程；进度只以服务端确认的块为准。

- [ ] **UC-01 实现上传 API 封装**：对 init、pending 列表、单会话查询、PUT 分块、complete、cancel 做类型化客户端；自动带同源 Cookie；支持 `AbortSignal` 和单请求超时；把服务端错误解析成可显示的错误码/中文消息；不要把登录令牌放 URL 或 localStorage。
- [ ] **UC-02 在浏览器实现同一套文件指纹**：用 Web Crypto 分块/读取头尾各 64 KiB 计算 SHA-256；把名字、大小、lastModified、头摘要、尾摘要按 US-01 的固定格式生成最终指纹；小文件和 0 字节文件正确；同一次选择/重新选择的同一个文件得到同指纹；只改内容但名/大小/时间相同的文件能被头尾摘要区分。用固定向量与后端结果比对。
- [ ] **UC-03 设计并实现上传任务状态机**：每个文件一个独立 task，至少区分等待、计算指纹中、上传中、重试中、已暂停、校验合并中、已完成、失败可继续；保存 file 句柄（不持久化）、uploadId、chunkSize、totalChunks、uploadedParts、已确认字节、error、重试次数、进度；状态转换集中管理，完成或失败不能让其他文件一起停。
- [ ] **UC-04 实现上传初始化和自动续传匹配**：用户新选多个文件后并发上限内逐个 init；若服务端返回已有的 pending 会话（`resumed`），用其 uploadedParts 初始化进度并显示“已跳过 X 个已上传分块”，只排缺失块；否则从 0 开始；有可选批次归档信息时只对新会话生效；服务端返回的 chunkSize/totalChunks 覆盖任何本地假设。
- [ ] **UC-05 实现分块发送和真实进度**：用 `Blob.slice(index*chunkSize, min(...))` 取块，浏览器内算该块 SHA-256 后以原始二进制 `PUT`，带块摘要头；默认每个文件同时最多 2 个分块（可设为 1），不同文件有独立队列和全局并发上限，一个文件暂停/失败不阻塞其他文件；只在收到成功响应后把该块字节计入进度，显示百分比、已确认字节/总大小、分块进度；重发已确认块不能多加进度。
- [ ] **UC-06 实现超时、自动重试和手动继续**：网络错误、超时、5xx 等临时失败对同一块指数退避重试，默认最多 3 次，重试期间不把块标成功、不重复排并行请求；4xx 校验错误不计成功并给出具体原因；达到上限进入“上传失败”可点击继续/重试，已经确认的块不丢。所有重试幂等，服务器已经收下但响应丢失时可安全重传同一块。
- [ ] **UC-07 实现暂停、继续和取消**：暂停用 AbortController 中止在途分块请求且不再发新请求，用户主动取消的请求不显示为失败，任务进入已暂停并保留服务端分块；继续时查询/重新 init 取服务器 uploadedParts，只补缺块；取消前说明“将丢弃已上传的临时分块”并要求确认，确认后中止请求并调用 DELETE，成功后移除任务；失败时保留任务可重试。其他文件不受影响。
- [ ] **UC-08 实现完成和结果入库**：当服务端已确认全部块且确认字节数等于声明大小时进入“正在校验合并”，只调用一次逻辑上的 complete，超时/5xx 可安全重试；完成成功前不能显示为已完成或加入资料库；成功后刷新资料库/结果数并把任务标已完成（可留在面板），保留完成文件信息；complete 返回缺块 409 时按详情补传，不能卡死或重复建文件。
- [ ] **UC-09 实现刷新/重开后的未完成上传入口**：应用启动后请求 `GET /api/uploads?status=pending`，在资料库或上传入口给出可见数量/提示；打开面板显示待续传任务；点击继续时弹出文件选择器，只选这个待续传任务的同一个文件。若计算指纹和选中任务不一致，明确提示“文件不匹配，未续传”，保留旧任务，不把新文件接到旧 uploadId；若 init 返回的 uploadId 与目标不同也不能继续。匹配成功才显示跳过数量和剩余进度。过期 410 时提示原任务已过期、需重新上传并清理/隐藏该提示。
- [ ] **UC-10 实现上传面板的批次归档选项**：上传前可选一个归档目录、多个标签和描述，应用到本次新上传的文件；留空也允许；不改变已存在待续传会话保存的归档信息；标签和目录选项与归档模块共用数据；即使提交时目录被删，完成也不能生成坏记录；上传完成后资料库看到这些信息。
- [ ] **UC-11 实现上传入口和拖拽**：资料库页有清晰“上传”按钮，支持一次选择多个任意类型文件；支持把多个文件拖入页面/上传区域并显示拖拽悬停反馈；只处理文件，不承诺文件夹整体上传；不因 `accept` 限制只选文档或媒体；空选择、重复选择同一文件作为新上传应该产生新的上传任务，不覆盖之前已完成的文件；拖入/选择后自动排队开始。
- [ ] **UC-12 实现上传任务面板**：显示每个文件名、大小、真实进度条/百分比、已确认/总字节、当前状态；提供暂停、继续、取消、重试等当前状态允许的操作；合并时显示“正在校验合并”；显示成功/失败/过期/不匹配提示；刷新后没有原文件句柄的待续传项提供“继续并选择文件”与取消；已完成项有明确完成反馈且不再占着活动上传；上传记录多时面板可滚动、不撑破布局。
- [ ] **UC-13 编写上传客户端测试**：模拟多文件并发、一个暂停另一个继续；进度只随确认增长；初始已收块跳过数正确且请求过已收块（用请求记录/拦截验证只补缺块）；暂停中止在途请求、恢复不重传；网络失败触发有限重试；失败后继续成功；取消后服务端记录和分块消失；完成前不显示成功；刷新后 pending 列表出现；重选不同文件被拒绝；过期任务明确提示。
- [ ] **UC-GATE 门禁**：用至少能切 3 块的文件在浏览器走通：显示进度 → 暂停 → 继续 → 刷新 → 重选同文件续传 → 合并成功 → 资料库出现文件；再中断服务重启后续传一次；最终下载/校验与原文件 SHA-256 一致。（若放最后统一测，至少此阶段保证代码路径和单元测试通过。）

---

## I. 在线预览（PV）

目标：本轮必须交付的 P0。支持格式必须真正在浏览器里看到内容，不能用文件信息卡片或只能下载代替；任何格式失败都能下载原文件，且预览不会修改原文件。建议预览地址 `GET /api/files/:id/preview`，详情走文件详情接口。

- [ ] **PV-01 实现受保护的预览读取接口**：仅登录且有效会话可访问；按 id 查未删除文件并用 `storage_key` 流式读取原文件；登录失效、账号停用、文件已删除均取不到内容；支持 HEAD 和 GET；响应使用安全 MIME 映射和 `nosniff`；根据文件类型设置合适的 inline/缓存策略（敏感文件避免被共享缓存保存），并为不可信内容设置隔离/沙箱策略，不能直接作为页面执行。
- [ ] **PV-02 实现 HTTP Range**：音视频、PDF 等预览支持单段 `Range: bytes=start-end`：有效范围返回 206、正确 `Content-Range`、`Content-Length`、`Accept-Ranges: bytes`；开放结尾和 `bytes=start-`、`-suffix` 正确；越界/非法范围返回 416 和 `Content-Range: bytes */size`；0 字节文件、结尾越界裁剪、多段范围按合理约定处理；拖动进度只用已请求范围，不要求先加载整个大文件。确认带 Cookie 的 `<video>`/`<audio>`/iframe 请求和 Range 请求均可用。
- [ ] **PV-03 实现预览弹层外壳**：点击卡片打开；从详情接口取最新元数据，显示标题、上传人、上传时间、大小、目录、标签、描述；提供编辑信息、下载、删除、关闭入口；打开时加载中、失败时可重试/保留下载删除；加载完成前不显示空白；预览本身绝不发送会修改文件的请求。
- [ ] **PV-04 处理弹层交互和资源生命周期**：ESC、关闭按钮、遮罩点击（避免查看器内误触）可关闭；处理焦点进入/返回和可访问名称；关闭时中止在途 fetch、暂停/销毁 audio、video、PDF iframe，撤销 object URL，避免后台继续播放或内存泄漏；一次只显示一个预览；打开另一个文件时旧预览不会串内容；编辑后元数据同步；删除成功后关闭并刷新列表。
- [ ] **PV-05 实现图片预览**：支持 JPG/JPEG/PNG/GIF/WebP/BMP/SVG，使用 `<img>` 或等价安全图片元素按比例适配弹层，不拉伸裁切；加载中有反馈；损坏或浏览器不支持时显示无法预览并给下载按钮；SVG 只作图片显示，绝不能把 SVG 源码内联到页面 DOM 执行脚本；图片加载失败不影响下载/删除。
- [ ] **PV-06 实现视频和音频预览**：视频用带播放、暂停、进度、音量、全屏控制的播放器，音频用带播放、暂停、进度、音量的播放器；使用受保护的预览地址按需加载并 Range 拖动；预加载元数据即可，不要自动下载整段；监听加载/播放失败并显示“浏览器无法播放该编码/文件”类提示，始终保留下载原文件；关闭弹层停止播放。
- [ ] **PV-07 实现 PDF 预览**：对 PDF 使用浏览器内嵌只读查看，支持翻页和缩放；加载中/失败有明确反馈；损坏或加密 PDF 显示可见的失败/需要密码提示并可下载，不能一直转圈或静默空白；优先保持浏览器原生能力，若内嵌查看器无法暴露错误，增加轻量预检或可控查看器来满足可见错误提示与降级。验收时必须用真实可翻页 PDF、损坏 PDF、加密 PDF 各测试一次。
- [ ] **PV-08 实现 DOCX 预览**：仅 `.docx`；在浏览器端获取原文件，用 `docx-preview` 只读渲染段落、标题、列表、表格、图片等；保留基本排版但声明不保证与 Microsoft Word 像素级一致；旧 `.doc` 明确走不可预览分支。预览 HTML/DOM 必须视为不可信内容：放入禁用脚本的沙箱/隔离容器、清理危险属性/链接、限制外部资源，不能让文档内容在主应用引发脚本执行或窃取会话；样式不能污染主界面；加载失败显示提示并可下载。
- [ ] **PV-09 实现 Excel/CSV 预览**：用 SheetJS 在浏览器端解析 `.xlsx`、`.xls`、`.csv`；显示工作表标签/切换和只读表格；每个工作表最多展示前 500 行、前 50 列，超出时显示“仅展示部分内容，可下载查看完整文件”；不执行宏、不重新计算公式、不把单元格内容当 HTML 渲染（必须由 React 文本转义），日期/数字/空单元格显示合理；解析失败、加密文件或超大工作簿给出失败提示并可下载。
- [ ] **PV-10 实现文本预览**：支持 TXT、MD、LOG、JSON、HTML 等常见纯文本；只读取预览所需的前 200 KB（可用 Range），超出显示截断提示；UTF-8 解码失败时提示下载，不要输出乱码当内容；用 `<pre>`/文本节点转义显示，Markdown 不渲染成富文本、HTML 不执行、JSON 不执行脚本；空文件显示空内容提示；不试图整文件加载超大日志。
- [ ] **PV-11 实现不支持格式的统一降级**：PPT/PPTX、旧 DOC（单独提示）、压缩包、未知格式等显示文件信息、“暂不支持在线预览”和显眼下载按钮；所有降级状态都保留删除/关闭入口；不能把不支持格式的原始字节错误塞进浏览器当 HTML/脚本执行；预览失败不影响下载和删除。
- [ ] **PV-12 编写预览验证**：准备真实图片、可播放视频、可播放音频、可翻页 PDF、含段落/表格/图片的 DOCX、XLSX、XLS、CSV、TXT（含 `<script>` 字符串）、MD、损坏/加密 PDF、旧 DOC、PPTX/压缩包各验证一次；检查预览内容真实可见、加载和失败提示、下载出口、预览不修改原文件/校验值不变、音视频拖动触发 Range（206）、退出登录后地址取不到、关闭后停止播放、文本脚本字符串不执行。
- [ ] **PV-GATE 门禁**：需求 9.3 第 13 条与 9.5 要求的预览部分全部通过；每个支持格式在 Chrome/Edge 最新版实测，不能出现“只有文件信息没有内容”。浏览器不支持的编码友好失败。

---

## J. 下载到本地（DL）

目标：每个文件都能一键把原文件保存到用户本地，内容与上传原件一致，中文和特殊字符文件名正确。

- [ ] **DL-01 实现下载接口**：`GET /api/files/:id/download`，有效登录管理员可访问；按 `storage_key` 流式读取，不一次性读入内存；返回原始完整字节和正确的 `Content-Length`；`Content-Disposition: attachment` 使用 ASCII 安全回退名 + RFC 5987 `filename*=UTF-8''...` 正确编码中文、空格、引号、分号、括号、`%`、Unicode；去掉 CR/LF/NUL 防止响应头注入；文件名只作为展示，绝不拼路径。
- [ ] **DL-02 实现界面下载入口**：卡片菜单、预览弹层等每文件都有一键下载，直接走同源下载链接/等价方式，带 Cookie，不把原文件先整体读成 Blob 放浏览器内存；不把令牌放 URL；下载文件名是原始文件名而不是标题或存储名；浏览器原生下载交给用户保存到本地设备，不需要额外确认；权限失效/文件消失时接口拒绝。
- [ ] **DL-03 编写下载测试**：上传二进制及大文件后下载，逐字节/哈希相等；文件大小正确且流式；中文、空格、特殊符号原始名正确且响应头合法；账号停用/退出后旧下载地址失败；删除后下载地址 404；下载不计入预览失败；第一版不提供多选 ZIP。
- [ ] **DL-GATE 门禁**：在真实浏览器点击下载能把原文件保存到本地并打开/校验一致；需求 9.3 第 14 条通过。

---

## K. 永久删除（DEL）

目标：所有管理员都能删除文件；二次明确确认后永久删除，不能通过旧地址再访问，也不影响其他文件。

- [ ] **DEL-01 实现文件删除接口**：`DELETE /api/files/:id`，任何已登录管理员可用（共享资料库）；资源不存在 404；事务中删除文件记录及标签关联和应清理的完成会话；目录记录保留；提交后再安全删除 `uploads/` 下对应存储文件，删除磁盘失败要有重试或启动孤儿清理兜底；提交成功即旧预览/下载接口立即 404，重启不会复活；不得删除其他文件或用户输入路径指向的文件。并发重复删除只成功一次且最终都 404。
- [ ] **DEL-02 实现删除确认界面**：卡片菜单和预览弹层都能发起；弹层或对话框清楚显示文件标题，并明确写出“删除后无法恢复”；必须有取消和明确危险样式的确认按钮；确认前不能发 DELETE；提交中禁用防双击；成功后从列表移除/刷新总数，预览打开时关闭预览；失败保留文件并显示原因；不能把删除说成移入回收站。
- [ ] **DEL-03 编写删除测试**：组件/浏览器验证取消不会删；确认后列表消失、数量减一、旧预览和下载地址失效；磁盘存储文件被清；数据库行及关联清；其他文件和目录保留；管理员删除自己/他人上传的文件都可用；重启不重新出现；浏览器返回或直接输入旧 URL 无法取到；不做批量删除。
- [ ] **DEL-GATE 门禁**：需求 9.3 第 15 条与 9.5 的删除部分通过。

---

## L. 安全与权限收口（SEC）

目标：安全不能靠前端隐藏。认证和每个功能实现时同步做，最后集中审计一次。

- [x] **SEC-01 实现写请求同源/Origin 校验**：登录、初始化、上传初始化/完成/取消、文件编辑/删除、目录/标签修改、账号管理等所有非 GET/HEAD 请求校验同源；比较 Origin 与当前请求 Host/允许的开发地址，Origin 缺失或跨域直接 403；结合 `SameSite=Lax` Cookie 做 CSRF 防护；不要用 GET 做修改操作，不开放宽松 CORS。测试 Vite 开发代理同源和正式单服务都能工作，跨站请求被拒。（2026-12-26 完成；`server/src/middleware/same-origin.ts` 在 `createApp` 中全局挂载于 Cookie/JSON 解析之前：GET/HEAD 放行，其他方法要求 Origin 与 `req.protocol://Host` 规范化后一致；缺失、`null`、畸形、带路径、跨协议/主机/端口统一返回 403 `{code:"CROSS_ORIGIN_FORBIDDEN"}`，不进入业务处理器且不附加 CORS 头；`web/vite.config.ts` 设置 `server.cors:false`，代理保持 `changeOrigin:false` 因此保留浏览器 Host。`server/tests/same-origin.test.ts` 7 项覆盖安全方法、四种写方法同源放行、缺失/跨站/跨端口/`null`/畸形拒绝、校验先于 JSON 解析、跨站无 CORS 头与 Host/IPv6 规范化；全量 80 项、`npm run typecheck`、`npm run build` 通过。真实 `npm run dev` / `npm start` 冒烟：5173 页面经 Vite 代理同源 POST 得到 404（非 403），缺失/跨站 Origin 及 5173 Origin 直连 8787 均 403 且无 CORS 头；生产 8787 同源 POST 放行、缺失/跨站 403，清理后端口全部释放。后续登录/上传等所有 `/api` 写路由自动受保护，无需重复接线。）
- [ ] **SEC-02 落实密码和会话安全**：确认所有哈希都用随机盐 + scrypt，比较用 timingSafeEqual；数据库仅存会话令牌哈希；Cookie 设置 HttpOnly、SameSite=Lax、按环境 Secure；退出/停用/删除/重置/自改密码后旧会话立即失效；不把会话、密码、Cookie、哈希或 DB 密码写到日志、错误响应、localStorage、URL。注意 `COOKIE_SECURE=true` 时本地 HTTP 不可调试的说明。
- [ ] **SEC-03 添加安全响应头和隔离**：设置 `X-Content-Type-Options: nosniff`、合理的 Referrer-Policy、frame 限制（允许自身 PDF/DOCX 预览所需的最小设置）和 CSP；用户上传内容不作为应用同源脚本执行；文本用文本节点转义，SVG 只作 img，DOCX/HTML 沙箱禁用脚本，PDF/媒体按允许范围内嵌；错误页/404 不包含目录列表或文件系统路径。
- [ ] **SEC-04 统一 sanitizer 和错误脱敏**：集中处理文件名、标签、标题、目录名等用户输入的展示转义（React 默认转义，禁止随意 dangerouslySetInnerHTML）；所有 API 错误不返回 SQL、堆栈、MySQL 密码、绝对路径和内部会话令牌；日志只记录必要请求元数据且脱敏 Cookie/Authorization/密码字段。用错误密码、坏 SQL 输入、不存在 id 等测试不存在信息泄露。
- [ ] **SEC-05 上传与路径安全审计**：确认 uploadId/partIndex 严格校验；所有 `path.join` 输入来自生成的 ID 和整数索引，raw 原始名永不进入磁盘路径；测试 `../../`、Windows 盘符、反斜杠、URL 编码、超长索引、负索引、超大 body 都不能写/读到数据目录外，也不能指向其他上传的分块。`/uploads`、`/chunks`、`/data` 不暴露为静态资源。
- [ ] **SEC-06 权限矩阵自动化验证**：对每个路由列出访客/子管理员/root 三列预期，测试未登录 401、子管理员越权 403、拥有者校验、别人的上传 id 返回 404、会话停用后立刻失败；前端隐藏按钮不算通过；直接调用接口也要拒绝；root 唯一不可被提权绕过；私有视频/PDF/图片/文档字节未登录都取不到。
- [ ] **SEC-07 检查临时内容和缓存**：预览响应、下载响应、API 响应不因浏览器缓存导致退出后还能离线访问（敏感文件避免 public/shared cache；已取回内容无法收回的浏览器行为在文档说明）；输入输出、日志和 `.env.example` 不包含真实密码；测试数据、示例媒体和测试生成的数据库文件不进入交付仓库。
- [ ] **SEC-GATE 门禁**：需求 8.1、9.4 第 16/19 条通过；特别用浏览器实际验证文本里的 `<script>` 不执行、带脚本 SVG 不执行、未登录复制预览/下载 URL 401、别人的上传会话无法续传/取消/完成。

---

## M. 清理、恢复、持久化与性能（OPS）

目标：正常路径之外也要收得住尾：取消、过期、坏块、服务重启、并发和遗留文件都能被正确处理。

- [ ] **OPS-01 启动时准备和清理安全目录**：启动确保 `DATA_DIR/uploads`、`DATA_DIR/chunks` 存在且有写权限；清理上次崩溃遗留的、没有对应有效会话的临时分块/临时目标文件；孤儿识别要有明确命名规则和宽限期，绝不能删除仍被 pending 会话引用或已完成文件引用的内容；清理日志不输出敏感路径之外的用户内容（服务器内部日志可留路径但 API 不返回）。
- [ ] **OPS-02 实现定期过期清理**：服务启动时执行一次并按合理周期（建议每小时）清理超过 TTL 且无活动的 pending 会话：先在 MySQL 按 status/expires_at 条件确认并删除会话和 parts 记录，再删除对应磁盘分块目录；有活动且成功收块的会话不会被误删；不清理 `files` 和 completed 会话；多实例不考虑但要避免并发清理同一目录出错；停服时清除定时器。
- [ ] **OPS-03 实现孤儿和失败补偿清理**：为合并临时文件、原子改名后数据库失败、取消/账号删除后磁盘清理失败、进程在提交窗口崩溃等情况提供启动扫描或待清理队列；保证没有数据库引用的 chunk/tmp/正式文件最终清理，有数据库记录的文件不误删；设计明确的两阶段/补偿顺序以缩小不一致窗口，并在 README 或代码注释记录选择。
- [ ] **OPS-04 验证持久化与重启**：完成文件、管理员、目录、标签、会话、上传任务状态在停止并重启 Node 后仍在；关闭再启动 MySQL（或用相同磁盘数据库重开）后也仍在；上传一半重启 Node 后按 pending 续传成功；已删除文件重启后不出现；上传过期时间、会话失效等以 UTC 判断跨时区和系统时间显示正确。
- [ ] **OPS-05 实现性能底线**：上传校验和合并采用流式 I/O，常驻内存不随文件大小线性增长（分块校验可以有上限缓冲区）；列表不一次加载所有图片/视频，图片仅对当前页懒加载；数据库分页/筛选/排序/计数在 SQL 完成，不一次性取出全部再内存过滤；用大文件多块上传、较多文件列表观察并记录基本表现，不引入 Redis、队列或对象存储。
- [ ] **OPS-06 测试异常和并发**：模拟同一上传两个并发 complete、取消和分块上传同时发生、重复分块、两个客户端初始化同一文件、过期清理与 init 同时发生、删除目录与完成上传同时发生、删除管理员时仍有上传任务、服务在合并前后中断、MySQL 短暂不可用；结果必须符合 no duplicate、no corruption、no orphan、明确错误和可重试。
- [ ] **OPS-GATE 门禁**：在临时测试库/测试 DATA_DIR 下运行重启、过期、任务清理和中断恢复；检查上传成功后的 chunks 目录已清；取消/过期/删除账号后对应分块和记录在合理时间内消失；任何清理不会误删已完成的正式文件。

---

## N. 自动化验收、文档与交付（QA、DOC）

目标：把“我觉得能跑”变成“按需求 21 条逐项有证据”。测试使用独立测试数据库和临时 `DATA_DIR`，不污染真实资料。

- [ ] **QA-01 搭建测试基础**：用 Node.js 内置测试运行器写服务端/协议测试；Playwright 写浏览器端主流程；测试用独立 MySQL 数据库（如 `medialattice_test`）和每次临时 `DATA_DIR`，开始前迁移和清空、结束后释放连接；可调小 `CHUNK_SIZE_BYTES`（最小合法配置）或使用约 12 MiB 文件来确保至少 3 块；测试不依赖外网和真实用户资料。
- [ ] **QA-02 准备真实测试夹具**：生成或准备有效图片（含带脚本的 SVG 测试）、可播放 MP4/WebM 视频、可播放音频、正常 PDF、损坏/加密 PDF、含段落/表格/图片的 DOCX、XLSX/XLS/CSV、中文文件名文本、含 `<script>` 字样的文本、MD、旧 DOC、PPTX/压缩包等不支持格式；测试结束清理；不提交大体积或版权不明测试素材。
- [ ] **QA-03 覆盖服务端单元/接口测试**：迁移与配置（第 20 条）、认证会话、管理员权限、目录标签、列表搜索筛选排序分页、上传协议全部状态与边界、Range、下载头、删除事务、过期/孤儿清理；并发用两个独立 HTTP 请求真实验证；测试失败时能定位具体任务编号。
- [ ] **QA-04 覆盖浏览器初始化、登录和管理员流程**：Playwright 实际走第一次设置 root → 自动进入空资料库 → 退出 → 登录 → 刷新保持 → root 添加子管理员 → 子管理员登录看不到管理入口 → 停用后旧页面请求失败 → 启用/重置/删除的界面反馈；截图或断言关键提示。
- [ ] **QA-05 覆盖上传和断点续传端到端**：浏览器多选/拖拽上传、2 块并发、进度随服务端确认增长、暂停/继续只补缺块、上传到一半刷新/关闭重开→未完成入口→重选同一个文件→提示已跳过 X 块→完成、重选不同文件不匹配、网络阻断自动重试和失败后继续、取消清理、服务重启后续传；验证最终文件 SHA-256 与源文件一致；查看请求日志确认已收块没有被重复发送。
- [ ] **QA-06 覆盖核心功能闭环（需求第 21 条）**：至少用一张图片、一段可播放音视频、一份支持预览的文档，依次完成上传添加并归档 → 预览看到真实内容 → 修改标题/目录/标签并刷新仍存在 → 下载到本地逐字节/哈希一致 → 删除二次确认 → 列表和旧地址均不可访问 → 重启服务后不复活；再分别验证 DOCX、XLSX、CSV、TXT、PDF、旧格式降级。
- [ ] **QA-07 覆盖响应式、兼容和异常 UI**：Chrome 和 Edge 最新版各走一遍主流程；375px 宽度检查登录、资料库、搜索、预览、下载、删除、管理员表和上传面板无横向溢出且可完成操作；验证空状态、加载失败、接口 401/403、表单校验、重复点击都被妥善处理；浏览器控制台无未捕获异常。
- [ ] **QA-08 按需求第 9 节逐条签收 AC1–AC21**：建立 21 行验收清单，每行写“通过/未通过、验证方式或测试名、日期”；未通过不能算交付。重点复核 AC4–11 的上传与续传、AC12–15 的归档/预览/下载/删除、AC18 的 375px、AC19 的安全底线、AC20 的 MySQL 迁移和错误配置、AC21 的闭环。
- [ ] **QA-09 手工最终演练**：清空测试数据后按 README 从零准备数据库和 `.env`，用 `npm run db:migrate`、`npm run build`、`npm start` 完整启动一次；用两个浏览器标签模拟两个管理员进行关键操作；检查 service 重启、MySQL 重启后的状态；结束后保留演示数据或用测试库进行，不把真实密码写入仓库。
- [ ] **DOC-01 编写 README 启动手册**：环境要求（Node 24、MySQL 8.0+）、目录结构、安装依赖、如何启动 MySQL、创建 `medialattice` 数据库和专用 `medialattice_app` 账号的最小权限 SQL 示例（使用本地占位密码，不写真实密码）、复制 `.env.example` 为 `.env` 并配置、`npm run db:migrate`、开发模式、演示/生产构建启动模式、默认访问地址和端口、`DB_PASSWORD` 必填、数据库报错排查。
- [ ] **DOC-02 编写备份恢复说明**：说明只备份 MySQL 或只备份 `data/` 都不完整；给出 `mysqldump --single-transaction` 导出表结构和数据的示例（含字符集/UTC/凭据环境变量的安全写法）、将导出的数据库与 `data/` 配套备份；恢复步骤先停写/停服务、导入数据库、还原 `data/`、确认二者同一时间点再启动；提醒当前无自动备份。
- [ ] **DOC-03 编写使用与限制说明**：首次初始化、账号管理、上传续传要点（浏览器重开必须重选同一个文件）、支持和不支持预览的格式、永久删除无回收站、root 忘记密码使用本机重置命令、上传默认限制和可配置项；说明当前只在本地/受信环境使用，不宣称已安全公网可部署，并列出未来上云需补 HTTPS、`COOKIE_SECURE`、安全复核、备份监控等。
- [ ] **DOC-04 交付前清点**：确认 `.gitignore` 生效，提交内容不含 `.env`、真实密码、`data/` 用户文件、测试数据库、临时截图或大测试素材；`.env.example` 无真实凭据；项目只包含 P0 功能，没有为了 P1（回收站、批量 ZIP、PPT 预览等）拖延主线；根目录脚本、README 命令和实际可用脚本逐项对上。
- [ ] **QA-GATE 最终门禁**：需求 9.1–9.5 的 21 条验收全部有证据通过；核心流程可从全新环境按 README 重现；上述任何一项失败都不把整个 TODO 标为完成。

---

## 附录：需求验收编号 → 任务索引

| 需求验收 | 对应任务 |
| --- | --- |
| AC1 本地启动、全新空库仅初始化页 | BASE-06~09、DB-14、AUTH-04/05、QA-04 |
| AC2 登录、无默认密码、刷新保持、退出失效、并发初始化 | AUTH-01、AUTH-04~07、AUTH-12、QA-04 |
| AC3 子管理员增停启重置删、权限隔离、会话失效 | ADM-01~10、SEC-06、QA-04 |
| AC4 自动分块、真实进度、完成后才入库、SHA 一致 | US-02、US-06、US-09~11、UC-04~06、UC-08、QA-05 |
| AC5 暂停/继续不重传已成功块 | US-06、UC-07、QA-05 |
| AC6 刷新/关闭后重选文件续传、不误接不同文件 | US-02~04、UC-04、UC-09、QA-05 |
| AC7 服务重启后续传 | US-02~04、UC-09、OPS-04、QA-05 |
| AC8 网络失败重试、坏块拒绝、可继续 | US-05~06、US-14、UC-06、QA-05 |
| AC9 缺块 409、完成幂等、取消清理、迟到请求拒绝 | US-07~12、US-14、OPS-02、QA-03、QA-05 |
| AC10 大小上限、非法索引/分块、过期会话 | BASE-05、US-02、US-05、US-13、US-14、QA-03 |
| AC11 同名不覆盖、任务互不影响、重复块不超进度 | US-03、US-06、US-07、UC-05、UC-07、QA-05 |
| AC12 归档、目录、刷新保留、搜索筛选排序 | ARCH-04~08、LIB-01~12、QA-03、QA-06 |
| AC13 真实格式预览、范围请求、失败可下载、不修改原文件 | I 全部任务（PV-01~12）、QA-06 |
| AC14 下载内容一致、中文原名正确 | J 全部任务（DL-01~03）、QA-06 |
| AC15 删除二次确认、彻底删除、旧地址失效、重启不复活 | DEL-01~03、DB-12、QA-06 |
| AC16 未登录拒绝、上传归属边界 | AUTH-03、US-04、US-05、US-12、SEC-06 |
| AC17 重启 Node/MySQL 后数据仍在 | DB-01~03、AUTH-02、OPS-04、QA-09 |
| AC18 375px 无溢出并可完成核心操作 | LIB-05~11、PV-03~04、UC-11~12、ADM-08、QA-07 |
| AC19 安全底线（路径、脚本、日志、越界落盘） | SEC-01~07、ARCH-03、PV-05~10、QA-07 |
| AC20 MySQL 迁移幂等、错误配置明确失败、不退回 SQLite | BASE-04/05/09、DB-01~03、DB-14~15、QA-03 |
| AC21 上传添加→在线预览→归档修改→下载本地→删除全闭环 | QA-06、QA-08、QA-09，及 G/H/I/J/K 全部 GATE |

> 自查提示：每完成一个阶段，回来看对应 GATE 和附录索引是否都能勾选；只有代码没有验证证据的任务仍保持未勾选。
