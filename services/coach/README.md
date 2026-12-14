# 小步 · Step 在线伴学服务

工作台继续调用 `/api/companion/*`。Go 负责会话、授权、限流与业务数据，Python 负责题库、检索、教学策略、模型调用和离线回归的服务端版本。两端按 [Protobuf 契约](../../contracts/step/v1/coach.proto) 通信。FastAPI 只服务内部运维。服务端数据库统一用 PostgreSQL，pgvector 与全文索引放在 `step_ai` schema。开发者电脑上的 [SQLite 评测和 MCP](../../tools/coach/README.md) 可以独立使用。

```text
工作台 ── Pages 同源转发 / 浏览器直连 ── cd-api
                                     ├── Gin /api/companion/* ── Redis
                                     │           ↓ gRPC
                                     │       Python Step ── 可选模型
                                     │           ↓
                                     │       step_ai.* 题库、评测和自愿开启的账号记忆
                                     └── PostgreSQL 业务表与 learning_outbox
                                                      ↓ 独立 cd-events
                                                    Kafka
                                      ┌───────────────┴────────────────┐
                                 Go 日报消费组                     Python 选题消费组
                                 learning_daily                   step_ai.activity
```

## 免 Docker 预览

在 macOS 或 Linux 上准备 Node 24 以上、Go 1.25 以上、Python 3.12、uv、包含 vector 扩展的 PostgreSQL 17 和 Redis。用普通用户在仓库根目录运行。首次安装或前端代码变更后构建一次，日常预览只需要第二行。

```bash
(cd site && npm install --no-audit --no-fund && npm run build)
tools/dev/backend.sh preview
```

访问 [两数之和](http://127.0.0.1:8788/p/1/)。预览复用本机的静态构建，启动隔离的临时数据库、Redis、Go 和 Python，只转发伴学组。模型、Kafka、账号记忆与 GitHub 登录在这个预览里不启用。已占用的端口不会被接管。Ctrl+C 会停止本次进程并清理临时服务端数据，浏览器草稿保持原状。

- `tools/dev/backend.sh preview --check` 发出一条合成 L2 请求，检查服务返回的来源与站内专题后退出。
- `tools/dev/backend.sh preview --browser` 同时运行真实浏览器回归，需要 Chrome 或 Playwright Chromium。可用 `CHROME_PATH` 覆盖浏览器路径。测试中的账号面板和英文模型成功态使用本地替身。

## 持久化开发环境

以下命令从仓库根执行。使用 Node 24 以上、Go 1.25 以上、Python 3.12 和 uv。先安装前端依赖并生成静态站。默认开发配置只访问本机，运行前检查当前终端是否另外设置了 `DATABASE_URL`、`STEP_*`、`CODING_AGENT_URL` 等覆盖项。

```bash
(cd site && npm install --no-audit --no-fund && npm run build)
tools/dev/backend.sh up
tools/dev/backend.sh ai-init
```

在三个终端依次启动。打开 [本机练习题](http://127.0.0.1:8788/p/1/)，运行一个出错的示例，选中错例并点击「问小步错因」。不配置模型时，预期在 L2 看到规则诊断、选中用例和可用的相关专题。L1 方向首问直接在浏览器完成。

```bash
tools/dev/backend.sh ai
tools/dev/backend.sh api-ai
CD_API_GROUPS=companion tools/dev/backend.sh web
```

- 要看练习事件产生的评测样本，另开终端分别运行 `tools/dev/backend.sh events` 和 `tools/dev/backend.sh ai-consumer`。只有经 Go 成功保存的运行尝试会产生 `practice.run`。只灰度 `companion` 时，原站点保存的尝试不会自动进入这个主题。测试保存流程时还需开启 `progress` 并用隔离测试账号登录。
- 容器方式可将 `ai-init`、`ai`、`ai-consumer` 替换为 `tools/dev/backend.sh ai-containers`，Go 改用 `tools/dev/backend.sh api-containers`。使用本地 Compose 专用令牌和回环端口。容器实例与主机实例不能同时占用 8810、8811。结束时先停止前台命令，再执行 `tools/dev/backend.sh down`。开发数据卷会保留。
- 已有 PostgreSQL 与 pgvector 时，可以设置 `STEP_DATABASE_URL` 直接运行 `ai-init` 和 `ai`。Go 的 `DATABASE_URL` 可指向另一个业务数据库。初始化在一个事务内建表、安装扩展并写入题库，需迁移权限。PostgreSQL 17 原有卷切换到 pgvector 镜像前先备份并核对主版本、系统排序规则及扩展兼容性，建议使用新开发卷验证。

## 配置与职责

| 进程 | 配置 | 行为 |
| --- | --- | --- |
| Go | `REDIS_TLS=1`、`REDIS_CA_FILE` | 可选，验证 Redis 服务证书。支持 `REDIS_USERNAME` 和 `REDIS_PASSWORD`。Go 侧提供 CA 文件时自动开启 TLS |
| Go | `STEP_SESSION_OWNER` | 默认 `go`。Pages 管理登录、仅伴学灰度时设置 `pages`，Go 只读取有效会话，续期与清除由 Pages 处理。参见[首发与回退](../../docs/step-rollout.md) |
| Go | `STEP_GRPC_ADDR` | 可选，使用 `host:port`。留空沿用原有网关。独立 API 仍需 `SESSION_SECRET`，与同源入口采用兼容的登录会话配置 |
| Go | `STEP_GRPC_CA_FILE` | 私有 CA 的 PEM 文件。非回环地址固定使用 TLS 并校验服务名。回环地址设置此项也开启 TLS |
| Go | `STEP_MEMORY_KEY` | 账号记忆专用的稳定随机密钥，至少 32 字符。省略时关闭此功能。各副本必须一致，换键需另行设计数据迁移 |
| Go | `STEP_LEGACY_FALLBACK=1` | 显式允许在提交问题前探测服务。当探测返回不可用或未就绪，且旧网关已配置，才改走旧网关。默认关闭。已发出的问答不会因超时或错误再发一次 |
| 两端 | `STEP_SERVICE_TOKEN` | 内部请求的 Bearer 令牌，跨机器至少 24 字符。只在两端服务进程配置，避免放入浏览器变量 |
| Python | `STEP_DATABASE_URL` | 优先使用，缺省读取 `DATABASE_URL`。只接受 PostgreSQL URL。每个进程使用独立连接池，1 至 8 条连接 |
| 迁移进程 | `STEP_RUNTIME_DB_ROLE` | 可选，填已创建的数据库角色名。只授予运行和清理所需的数据读写权限，题库只读。角色须已具备数据库连接和扩展所在 schema 的使用权限 |
| Python | `STEP_HOST`、`STEP_HTTP_PORT`、`STEP_GRPC_PORT` | 默认 `127.0.0.1`、`8810`、`8811`。绑定共享接口要同时设置服务令牌和 TLS 文件。`STEP_ALLOW_PLAINTEXT=1` 仅供回环端口映射的开发容器 |
| Python | `STEP_TLS_CERT_FILE`、`STEP_TLS_KEY_FILE` | 同一对服务端证书链和私钥同时用于内部 HTTPS 与 gRPC。更换后滚动重启 |
| Python | `STEP_MODEL_BASE_URL`、`STEP_MODEL`、`STEP_MODEL_KEY` | 可选，按需配置兼容 `/chat/completions` 的模型。前两项同时提供，Base URL 包含所需版本前缀。仅本机测试替身可使用 HTTP |
| Python | `STEP_MODEL_TIMEOUT`、`STEP_MODEL_CONCURRENCY` | 默认每次 5.5 秒，每个进程最多 8 个同时在途的推理。超过并发上限直接走规则。不会为了重试反复发送学生内容 |
| Python | `STEP_METRICS_TOKEN` | 可选，至少 24 字符。设定后只用于指标抓取，无法调用运维接口。缺省使用服务令牌 |
| 选题进程 | `STEP_KAFKA_BROKERS`、`KAFKA_TOPIC`、`STEP_KAFKA_GROUP` | 逗号分隔的 broker 地址。默认主题 `codingdance.learning.v1`，组名 `step-curriculum-v1`。与 Go 日报使用不同消费组 |
| 选题进程 | `STEP_KAFKA_TLS=1`、`STEP_KAFKA_CA_FILE` | 可启用校验服务端证书的 TLS，私有 CA 可选。默认本地 Compose 为明文，当前未接入 SASL。Go 事件进程单独使用 `KAFKA_TLS=1` 和可选 `KAFKA_CA_FILE` |
| 清理进程 | `STEP_RETENTION_DAYS` | 默认 30，允许 1–365。执行 `tools/dev/backend.sh ai-prune` 后生效。Kafka 回执与异常坐标固定保留 90 天 |
| Python | `STEP_REPO_ROOT` | 源码运行默认从包位置确定根目录。镜像内为 `/srv`，只复制所需公开教材与运行包 |

## 请求、记忆和数据边界

1. 浏览器只在明确动作后请求服务。按题、代码版本和用例筛选对话。首个请求兼容旧版网关，服务确认自己管理题库后，同一页面在接下来 60 秒内不重复发送题解材料、题名或重复的错误字段。发送失败会取消这项优化。静默和方向首问均不额外探测状态。
2. Go 只向 Python 传契约字段。Python 只从受版本控制的题库取材。最多四轮历史、四个调试步骤、每步四个变量变化。模型最多接收 6,000 字符代码，截断时标明内容不完整。调试信息需要主动分享。L1 不带高阶材料、历史、记忆摘要或参考专题。在线模型一旦开启，选定的代码、问题、错例和允许的摘要会发送给所配置的模型服务，应同时核对该服务的数据保留设置。
3. 只有在对应服务已启用且用户登录后，打开「复练记录」才读取账号偏好。`GET /api/companion/memory` 查看，`PUT` 需显式同意，`DELETE` 关闭并清除。新登录使用服务端会话中的 GitHub 数字编号和独立密钥计算 HMAC。旧会话缺少编号时提示重新登录。Python 数据库不接收 GitHub 令牌、账号名和原始编号。
4. 账号记忆仅包含题号、求助次数、含失败记录的求助次数、最近结果类别和更新时间。一次运行后多次追问会分别计数。它与浏览器本机的练习统计分开。关闭功能会级联删除记录，新的同意会生成新版本，旧的在途请求不能写回。清理任务删除过期明细，保留开启偏好直至用户关闭。
5. `generation` 只记请求编号、题号、引擎、降级原因、耗时和供应商报告的 token 等运行指标，不带账号标识、代码、原问题、模型答复或变量值。匿名指标与 Kafka 汇总单独保留。现有刷题进度和题解保存逻辑另有独立生命周期。
6. 选题消费者在同一事务完成事件去重和按北京时间聚合，成功后才提交该分区的 offset。忽略伴学回复事件，非法消息只留坐标。消费中断后可由进程管理器重启，回放范围应短于回执保留期。它按失败次数选出待回归题目，不自动调用付费模型。

## 检索和内部接口

公开课件包含 100 题和 22 专题，两种语言共 244 条。索引按资源内容、特征算法版本和评测样例生成版本号。导入后保留旧版本，滚动升级期间每个实例只读自己的版本。旧索引的回收由运维确认没有实例引用后再做。

中文相邻双字、英文分词、章节标题、易错点和术语表进入 PostgreSQL 全文检索。结合词频、逆文档频率、384 维有符号特征哈希和题型关系，使用 pgvector 精确余弦排序与加权倒数排名合并。这里没有训练或调用语义嵌入模型。当前题库很小，保留精确搜索，暂缓 Elasticsearch 与近似向量索引。问答按已知题号取材，相关专题最多两个，只接受明确关联的同语言站内路径。

以下例子针对默认本机无令牌实例。在共享网络中使用 HTTPS 并按配置提供授权头。浏览器端无需接触这些地址。

```bash
curl -fsS http://127.0.0.1:8810/readyz
curl -fsS http://127.0.0.1:8810/v1/search -H 'Content-Type: application/json' \
  -d '{"locale":"zh","query":"按层访问树节点","limit":3}'
curl -fsS http://127.0.0.1:8810/v1/evaluations -H 'Content-Type: application/json' \
  -d '{"problem_ids":[1,20,62,102,146]}'
curl -fsS -X POST 'http://127.0.0.1:8810/v1/evaluations/from-activity?days=7&limit=5'
curl -fsS 'http://127.0.0.1:8810/v1/report?days=7'
```

`/healthz` 表示进程存活。`/readyz` 另检查当前索引是否齐备，启动前须先运行 `bootstrap`。`GET /v1/evaluations/{id}` 返回逐项检查结果。无失败活动样本时选题接口返回 409，单实例已有评测运行时返回 429。`/v1/report` 汇总近 1–90 天内的调用次数、P95、token 和练习分布。只有供应商返回用量时才累计 token，不能直接换算账单。`/metrics` 暴露 Prometheus 指标，配套 [Grafana 面板](../../deploy/observability/step.json)需同时采集 Go 与各 Python 实例。

## 独立预览的模型额度

`STEP_PREVIEW_METERED=1` 仅适用于专用的 `coding-dance-preview`。Python 将校验服务身份和固定模型地址，只批准来自受保护预览入口的显式问答。独立 Worker 在转交 Workers AI 前持久化扣减，使用完后返回 `budget_exhausted`。一次请求最多执行一次推理，超时与输出未通过校验都不会自动重试。检索、诊断、调用统计与账号记忆仍由 PostgreSQL 管理。详见[模型中继与验收](../../deploy/preview/model/README.md)。

## 独立验证

下列测试会建表、写入合成样本和执行过期清理。使用专用测试库。CI 使用全新容器。本机如要保留开发数据，先另建独立数据库并替换连接串。

```bash
export TEST_STEP_DATABASE_URL='postgres://step:local-development-only@127.0.0.1:55432/step_test?sslmode=disable'
uv sync --project services/coach --frozen
tools/coach/generate-proto.sh
(cd services/coach && TEST_STEP_GO=1 uv run --frozen pytest -q)
(cd services/coach && PYTHONPATH=. uv run --frozen python tests/measure_search.py)
(cd services/coach && PYTHONPATH=. uv run --frozen python tests/measure_latency.py)
(cd services/coach && uv run --frozen ruff check step_ai tests && uv run --frozen ruff format --check step_ai tests)
```

`TEST_STEP_GO=1` 会生成短期本机证书，启动模型 HTTP 替身，从真实 Go handler 经 TLS gRPC 验证 Python、PostgreSQL、账号隔离和失败降级。运行需要 Go、OpenSSL。测试不会读取实际模型配置或发送外部模型请求。手工联调测试可以在本机未配置模型的服务运行时执行以下命令。

```bash
TEST_STEP_GRPC_ADDR=127.0.0.1:8811 node site/functions/_lib/test/bff.test.ts
STEP_EXPECT_RPC=1 node tools/practice-ui/coach.test.mjs
TEST_STEP_PYTHON="$PWD/services/coach/.venv/bin/python" \
  KAFKA_HOME=/path/to/kafka_2.13-4.4.0 python3 tools/dev/test-middleware.py
```

- 延迟基线在同一个 Python 进程中启动回环 gRPC 客户端与服务端，连接实际测试 PostgreSQL。先预热 8 次，再并发 8 路运行 200 条双语 L2 请求，核对每条调用是否落库。计时不含 Go、浏览器、公网或模型，不适合推算线上吞吐量。
- 800 条合成回归覆盖 100 题、双语、方向首问、错例、代码点评和 ACM 读写。用公开样例的实际输入、期望值和人为构造的不同输出，检查证据呈现、档位、引用、部分通过边界及重点题写法。不会执行学生代码或评分模型的实际教学效果。
- 题名与专题名共 244 条，首位命中 244 条。手工调优集 48 条，前三命中从 30 条提高到 43 条。冻结算法后补充 40 条不同问题的口语描述，前三命中中文版 16/20、英文版 12/20。测试集规模有限，后续修改检索策略时需再补全新样本。
- 镜像和集群配置见 [Helm 说明](../../deploy/helm/step-ai/README.md)。接口参考 [gRPC Python](https://grpc.io/docs/languages/python/quickstart/)、[gRPC Go](https://grpc.io/docs/languages/go/quickstart/)、[pgvector](https://github.com/pgvector/pgvector)、[Psycopg 连接池](https://www.psycopg.org/psycopg3/docs/advanced/pool.html)和 [aiokafka 消费 API](https://aiokafka.readthedocs.io/en/stable/consumer.html)。
