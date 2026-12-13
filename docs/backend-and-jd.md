# 前后端分离与岗位能力对照

## 当前进度

准备部署时，先看[资源分配、伴学灰度与回退](step-rollout.md)。仅转发伴学组时，建议配置 Go 侧 `STEP_SESSION_OWNER=pages`，由 Pages 独立管理登录续期。

网站的公开题库仍由 Pages 提供。动态业务可以走原有 Pages Functions、同源转发到独立 Go 服务，或由浏览器直连 Go。后两种方式都已在本机通过真实浏览器验证。云端生产切流、真实账户登录和跨域同步仍需在目标环境核验。

| 业务 | 代码入口 | 分离情况 |
| --- | --- | --- |
| 题目、专题、中英文资源、动画、练习数据 | `site/functions/api/{problem,practice,topic,en}` | 保留在内容站点。已有 R2、静态资产、仓库回退 |
| 会话和基本 OAuth 流程 | `site/lib/progress.tsx`、`internal/api/auth.go` | 可选 Go。已有本地替身登录、回调、退出验证。跨域桥接、同步和联动登出仍归 Pages |
| 进度、草稿、题解、设置、同步 | `site/lib/api-base.ts`、`internal/api/pg_store.go`、`internal/api/git_worker.go` | 可选 Go。支持 PostgreSQL 和已有 Git 同步队列。独立进程未配置数据库时仅适合本机开发 |
| 运行和调试 | `site/lib/practice/remote.ts`、`internal/api/cluster_companion.go` | HTTP 与 WebSocket 共用服务选择规则，后端调度已有运行节点 |
| 伴学业务 API | `internal/api/step.go`、`internal/api/companion.go` | Gin 管理伴学路由组的 6 个路径，包括状态、聊天、提示检查、提示揭示、复盘及账号记忆。其余业务保留原有 Go HTTP 处理器 |
| 独立 AI 服务 | `contracts/step/v1`、`services/coach` | Go 经 gRPC 调用 Python。FastAPI 提供内部运维，Pydantic 校验上下文。PostgreSQL 全文与 pgvector 检索、账号记忆、合成评测和 Kafka 选题消费已打通 |
| 异步事件和日报 | `cmd/cd-events`、`internal/learning`、`internal/stream` | 独立进程，API 请求路径不依赖 Kafka 在线。仅在配置后启用 |

### 为什么要区分两种切换方式

`site/lib/api-routes.ts` 定义业务分组 `auth`、`progress`、`runner`、`companion`。未指定分组时，配置过后端地址的部署继续转发全部已支持的业务。`none` 可以暂停该层的全部转发。

1. 推荐先让浏览器继续请求同一域名，在 Pages 服务端配置 `CD_API_UPSTREAM` 和 `CD_API_GROUPS=companion`。登录账户和用户进度仍走原有逻辑，公开题库不变。配置撤销后，下一次请求恢复到 Pages。
2. 若前后端分域构建，在前端构建期配置 `NEXT_PUBLIC_API_BASE_URL` 和 `NEXT_PUBLIC_API_GROUPS`。业务 HTTP 默认携带凭据；调试 WebSocket 使用相同选择。首次试用先选 `companion`。浏览器直连的地址必须是公开可访问的 API 根地址。撤销需要重建前端。
3. 两层可共存。直连组不再经过 Pages，其他路径仍会应用 Pages 自己的路由配置。切换写请求时只让一个后端负责，不在请求失败后对另一份存储重放。
4. 登录回调地址、Cookie 作用域、允许的站点来源和会话兼容性是跨域部署前置条件。仅开放跨域 HTTP 不会共享两个域名的登录状态。现阶段多域名站点宜保留同源入口，生产启用 `auth` 前单独验收登录、续期、退出、进度回填和跨域同步。

## 从岗位要求得到的取舍

依据用户提供的本地 `job-posting.md` 招聘快照。按附录前的四级标题拆得 63 个岗位段落，其中有不同城市、相似岗位和重复要求。原文概览写 61 条，这里按正文统计，不把重复段落当成独立招聘机会。对正文去掉链接后，每组关键词在同段内最多计一次。它只用于本项目选型，不能代表当前招聘市场。

| 本地岗位样本 | 典型要求 | 本项目可运行的证据 |
| --- | --- | --- |
| 字节跳动 AI Agent 全栈实习 | 前后端联调、工程工具、工作流与持续集成 | React / TypeScript 练习工作台、Go API、按业务灰度、Playwright 与 CI |
| Kimi Code 研发 | 工具调用、执行记录、故障定位与回归 | 调试轨迹只取匹配的运行版本与用例，模型失败仍可重跑同一例，Python 评测入库 |
| Kimi Agent 后端 | Go、关系型数据库、Redis、消息队列 | 多进程共享滑动窗口、原子额度、PostgreSQL 事务、独立 Kafka 消费组 |
| 小红书 AI Agent 发布后端 | Redis、Kafka 等服务组件 | 拒绝超量预占、事务内入队、租约重领、消费去重、消息异常隔离和报表 |
| 快手 Agent 后端、滴滴 AI Agent | 轨迹、可观测性、Python / SQL、失败归因 | Prometheus / OTLP、Grafana 面板、失败归因、PostgreSQL 评测与检索、本机只读 MCP |

工具调用或 MCP、上下文或记忆分别在 36 段出现。Python 在 34 段出现，评测或评估在 33 段出现，可靠性或可观测相关词在 23 段出现，Go 在 14 段出现。Redis 或 Valkey 只在 4 段出现。选用中间件的理由是有跨副本协调和可重放统计的实际任务。现有后端沿用 Go 与 PostgreSQL，同一条练习请求无需再维护第二套 Java 服务或重复数据库。

## 按岗位任务拆分的服务

Python 可以承接在线 AI 工作负载，模型调用与数据库访问使用异步 I/O。Go 处理外部流量、业务事务和限流，Python 可以独立升级模型策略和回归集。前后端分离按业务组渐进启用，站点仍可单独运行。服务间使用版本化 Protobuf，Go 只向 Python 转交允许的字段。模型未启用时，Python 能独立完成规则诊断、相关专题检索和复练建议。

在线写入和跨副本检索放在 PostgreSQL。SQLite 保留给单机评测和 MCP。当前仅 244 个双语检索条目，先测精确余弦距离与全文排序，暂缓引入 Elasticsearch。检索用本地词特征，不能代表预训练语义模型的能力。部署准备包含锁文件、Dockerfile、Helm、健康探针、定时清理、指标和 CI 入口，实际发布取决于环境配置。

## 中间件怎样工作

```text
工作台 ── 题面与动画 ─────────────→ Pages
   ├── 伴学请求 ── 同源转发或直连 ──→ Go / Gin ── Redis 共享窗口与额度
   │                                   └── gRPC ──→ Step AI ──→ 可选模型
   │                                                  └── PostgreSQL + pgvector
   └── Go 保存运行结果 ── PostgreSQL 业务事务
                         ├── git_sync_outbox → 既有 Git 写回
                         └── learning_outbox → cd-events → Kafka
                                                          ├── Go 日报与回执
                                                          └── Python 评测选题与回执
```

### Redis 或 Valkey

- `REDIS_ADDR`、`REDIS_PASSWORD` 可替代已有的 `VALKEY_ADDR`、`VALKEY_PASSWORD`。只配置其中一组即可，地址格式为 `host:port`。连接由 go-redis 复用。可用 `REDIS_USERNAME` 指定 ACL 用户，`REDIS_TLS=1` 开启 TLS，私有根证书使用 `REDIS_CA_FILE`。
- 伴学以 Redis 服务端时间维护 60 秒滚动窗口。Lua 在一次操作中移除过期成员、检查上限、记录被接受的调用并设置到期时间。每个登录用户或访客来源每分钟最多 30 次。访客取 Go 连接的远端 IP，若多名访客共用反代地址，可能共享窗口。上线前按实际受信任的代理拓扑核对访客归属。
- 模型状态只缓存上游能力，正结果最多 30 秒、负结果 5 秒。单个进程合并同时发起的查询，Redis 共享已完成的结果。用户会话逐次解析。状态只表示配置和探测结果，实际引擎以单条回复为准。
- 云端额度按北京时间日期分键。Lua 原子检查上限、递增、设置有效期，退款最低到零。Redis 不可达时，伴学限流退回进程内；云端收费额度无法确认时返回 503。浏览器本地运行、首问和查看题目仍可使用。

### PostgreSQL 与 Kafka

- 仅配置 `LEARNING_EVENTS=1` 且使用 PostgreSQL 后，成功保存的 `run` 尝试才和 `practice.run` 事件在同一个事务写入。草稿、仅保存解法和未保存的运行不产生练习事件。既有 Git 写回继续独立工作。
- 伴学回复的 `coach.reply` 记录接口、引擎或降级分类与耗时。伴学统计写入限时 150 毫秒，失败增加丢弃计数，不中断回答。纯浏览器首问和本地复练不会被发送到 Kafka。Kafka 不携带学习者标识。可选的跨设备账号记忆在独立数据库表里按用户授权维护。
- Go 发布与消费进程可配置 `KAFKA_TLS=1`、`KAFKA_CA_FILE`，Python 使用 `STEP_KAFKA_TLS=1`、`STEP_KAFKA_CA_FILE`。后者独立于模型和账号记忆，按题号统计练习结果。两端均校验 broker 证书，未启用 SASL 或客户端证书。
- `cd-events` 通过 `FOR UPDATE SKIP LOCKED` 和 30 秒租约领取事件，提交领取动作后再等待消息确认，发送超时为 8 秒。失败后按 1、2、4 秒递增，最长间隔 300 秒。过期租约可被其他实例接管，旧发布者不能替新租约确认。队列没有人为设定的最大重试次数。
- 消费者关闭自动提交。数据库用同一条 SQL 写入唯一回执并累加日报，成功才提交 Kafka offset。崩溃后可能重投，事件 ID 去重保证同一回执有效期内只计一次。新客户端重复提交同一业务请求不等价于同一条消息，仍需业务层另行处理。
- 不合规记录只保存主题、分区与偏移。已发队列保留 7 天，回执和异常坐标保留 90 天。未发送事件不自动删除。回放窗口应短于回执保留时间。消费者遇到持久化或提交错误会退出，应由进程管理器重启。观察日报时同时看 Kafka 消费进度和待发队列，后者归零只证明发布端没有积压。

## 本地运行

在已构建站点、装好 PostgreSQL + pgvector 和 Redis 的开发机，可直接运行 `tools/dev/backend.sh preview --browser` 验证同源请求链路。这个临时预览不启用 Kafka。日常使用和持久化环境见[独立 AI 服务](../services/coach/README.md)。

站点使用 Node 24 以上和项目依赖，后端使用 Go 1.25 以上。下列命令在仓库根目录执行。Compose 配置仅用于本机开发，所有暴露端口都绑定到回环地址，Kafka 为单节点明文 KRaft。生产集群、加密连接与访问控制需按目标环境单独配置。

```bash
(cd site && npm install --no-audit --no-fund && npm run build)
tools/dev/backend.sh up
tools/dev/backend.sh test
```

下面是保留原网关的联调方式。启用新版时先运行 `tools/dev/backend.sh ai-init`，另开终端启动 `tools/dev/backend.sh ai`，把下面的 `api` 换为 `api-ai`。独立选题进程使用 `tools/dev/backend.sh ai-consumer`。详细配置、容器替代路径与回退见 [Step 服务说明](../services/coach/README.md)。

分别在三个终端启动独立服务。Web 位于 `http://127.0.0.1:8788`，Go API 位于 `http://127.0.0.1:8798`。

```bash
tools/dev/backend.sh api
tools/dev/backend.sh events
CD_API_GROUPS=companion tools/dev/backend.sh web
```

该启动脚本默认使用本机测试数据库及随机会话密钥，默认没有配置模型、GitHub 或远程运行节点。配置实际开发资源时不要复用生产数据。若要验证 Go 保存路径，将 `progress` 加入服务组并在同一套测试会话中完成登录。

```bash
tools/dev/backend.sh report 7
(cd site && npm run test:coach-ui)
tools/dev/backend.sh down
```

`report` 只需要 PostgreSQL。`pending` 是待发送总数，`retrying` 包含正在尝试和等待下一次尝试的未发送事件，`oldest_pending_seconds` 表示最老事件的等待时长。`rejected_records` 与 `daily` 按指定的北京时间自然日统计。`down` 会保留开发数据卷。

### 不使用容器的故障恢复复测

本机需要 `postgres`、`initdb`、`psql`、`redis-server`、Java、Python 3.12、Go 和已解压的 Kafka 4.x。使用普通用户运行，脚本自行选取回环端口、建立临时数据目录、启动两个 API 进程并在结束后停止所有子进程。

```bash
uv sync --project services/coach --frozen
TEST_STEP_PYTHON="$PWD/services/coach/.venv/bin/python" \
  KAFKA_HOME=/path/to/kafka_2.13-4.4.0 python3 tools/dev/test-middleware.py
```

指定 `TEST_STEP_PYTHON` 时，临时 PostgreSQL 需要安装 vector 扩展文件。这一路还验证了 Go 发出的压缩 Kafka 事件可以由 Python 消费，重复投递只累计一次，异常消息只记一处坐标，按失败题抽取的 8 个双语合成场景通过。

加上 `TEST_MIDDLEWARE_TLS=1` 可用临时证书重建加密测试环境，需要 OpenSSL、keytool 和支持 TLS 的 Redis。Redis、Go Kafka 发布与消费、Python 选题消费使用 TLS。KRaft 控制器与临时 PostgreSQL 在本机回环地址运行。

验收覆盖 PostgreSQL 事务回滚、并发领取、过期租约、失败重试、真 Kafka 重复投递和异常记录。随后停止临时 broker，启动消费进程，向两个 API 交替发 31 次合成请求。前 30 次完成并入队，第 31 次限流。重启 broker 后核对 30 条回执、30 条发送确认、日汇总 30 和报表积压 0。

### 发布与回退

- 原有 Pages 配置无需开启中间件。先在预览环境验证 `companion`，再按业务逐组切换。模型配置专见[小步计划](companion-plan.md)。
- 观察 `/metrics` 的 `cd_companion_replies_total`、`cd_companion_reply_duration_ms`、`cd_companion_redis_fallback_total` 和 `cd_learning_telemetry_dropped_total`。部署侧不将个人内容作为标签。
- 若重点是恢复刷题，先撤回受影响的路由组。暂停新统计可关闭 `LEARNING_EVENTS`，保留 `cd-events` 清空待发事件。涉及进度存储切换时先核对 Git 写回队列和两侧数据，不对同一次操作自动重放。

参考 [Redis TLS](https://redis.io/docs/latest/operate/oss_and_stack/management/security/encryption/)、[Kafka TLS](https://kafka.apache.org/44/security/encryption-and-authentication-using-ssl/)、[Redis Go 客户端](https://redis.io/docs/latest/develop/clients/go/)、[Kafka 快速开始](https://kafka.apache.org/quickstart/)、[PostgreSQL 行锁与 SKIP LOCKED](https://www.postgresql.org/docs/current/sql-select.html)、[Docker Compose 启动依赖](https://docs.docker.com/compose/how-tos/startup-order/)。
