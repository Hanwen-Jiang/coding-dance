# 小步的首发资源分配与回退

2026-12-14 已在[独立受保护的预览环境](../deploy/preview/README.md)完成四阶段演练，使用合成账号和专用数据卷。以下是正式站点的分步计划。

先在 Cloudflare Pages Preview 验证 `companion` 一个业务组。保留现有题库、登录、进度和判题路径。模型走外部兼容接口，首轮不需要 GPU，也不需要为每个进程新购一台服务器。

[历史部署记录](go-modernization-issues.md)提到过 `ar-node-1` 上的 Go 预览环境、CNPG、Valkey、Tunnel 和 R2。这些只是可复用资源的线索。上线前核对当前节点余量、数据库扩展、路由归属和备份恢复情况。本文的配额是建议起点，未读取生产环境或测量线上负载。

## 资源如何分配

| 位置 | 首轮放置 | 扩容方式 |
| --- | --- | --- |
| Cloudflare Pages 和 R2 | 继续提供前端、题库、动画、登录和同源转发。保留 main 中的题目资源 | Preview 与 Production 的配置分开，先看资源响应和缓存命中 |
| 应用节点或现有集群 | `cd-api` 1 个副本，建议请求 250m CPU、256 MiB，限制 1 核、512 MiB。`step-ai` 1 个副本，请求 100m、128 MiB，限制 1 核、512 MiB | 先根据 CPU、内存、响应时间和模型并发分别调整。如果要求节点故障时仍可服务，将副本分散到不同节点，同时验证 gRPC 长连接的流量分布 |
| CNPG 或独立 PostgreSQL | 复用同区域的 PostgreSQL 17。预览专库与生产隔离，Python 使用 `step_ai` schema 和 pgvector。业务库与 AI 库允许分开 | 检查定期备份和恢复。先按每个 Go 副本最多 16 条、每个 Python 进程最多 8 条连接预留，再计入滚动发布、导入与清理任务的峰值 |
| 已有 Valkey 或 Redis | 共享滑动窗口与容量统计。预览用独立实例或独立环境，避免不同环境共用计数键 | 多个 Go 副本共用同一个环境的 Redis。关注连接失败、逐出和使用量 |
| Runner | 沿用原有隔离运行节点，保留现有 `/api/run`、`/api/dap` 入口 | 判题按排队时间、语言和执行槽位独立扩容，避免影响数据库与在线伴学 |
| Kafka 与异步进程 | 第一轮先关。确需采集事件后，优先复用已有受支持的集群，另起一个 `cd-events` 和可选的 Python 选题进程 | 按积压和消费延迟扩容。Go 日报与 Python 选题使用不同组，独立部署、独立重启 |

首轮应用常驻请求合计 350m CPU、384 MiB。限制合计 2 核、1 GiB。这里未计入现有业务、系统组件、数据库、导入任务或滚动发布时多出来的副本。若没有可复用的机器，小流量试用可以从 **2 核 4 GiB 的应用机配外部数据库和 Redis** 开始。若数据库、Redis 也要同机试用，建议从 **4 核 8 GiB 加独立持久磁盘和异机备份** 开始。两种单机方案都存在单点。公网请求量、模型费用、数据量和可接受的中断时间会影响最终配置。

## 按顺序发布

1. **准备预览数据。** 检查 PostgreSQL 是否提供 vector 扩展，准备迁移角色、运行角色和独立的 Preview Secret。在仓库根按 [Helm 说明](../deploy/helm/step-ai/README.md) 构建 Python 镜像，使用不可变的镜像版本。API 与 Python 版本来自同一次提交，Go 发布沿用已有管线。下面的命令只渲染清单，不会部署。

   ```bash
   helm template preview deploy/helm/step-ai \
     --namespace coding-dance-preview \
     -f deploy/helm/step-ai/values-preview.yaml \
     --set image.repository=registry.example.org/codingdance/step \
     --set-string image.tag="$(git rev-parse --short=12 HEAD)"
   ```

2. **先启内部服务。** Chart 只负责 Python 服务和相关任务。导入 Job 成功后检查 `/readyz`、当前教材版本和 244 条索引。`8810` 留给运维，`8811` 给 Go 调用。证书名称与集群 DNS 一致。复用现有 Go 服务时必须换成此次构建的版本，演示用临时数据库不能接生产。

3. **配置预览 Go 网关。** 下面只列非敏感配置。将预览站点的确切来源加入 `SITE_ORIGINS`。在部署系统注入会话密钥、数据库地址、同环境 Redis、服务令牌和私有 CA。Pages 与 Go 在同一预览环境内共用兼容的会话格式及密钥。需要账号记忆时再给 Go 提供独立 `STEP_MEMORY_KEY`。

   ```dotenv
   STEP_GRPC_ADDR=preview-step-ai.coding-dance-preview.svc:8811
   STEP_SESSION_OWNER=pages
   STEP_LEGACY_FALLBACK=0
   LEARNING_EVENTS=0
   ```

   `STEP_SESSION_OWNER=pages` 仅影响伴学路由。Go 只读有效的登录状态，已到期时将伴学请求视为未登录，交给原有 Pages 会话入口完成续期。Go 不会在这条路径改写或清除登录 Cookie。全部登录功能以后交由 Go 管理时可切回 `go`。

4. **最后切 Preview。** Tunnel 只把需要的业务路径交给 Go，保持 Python 运维接口、数据库、消息队列和监控端口在内网。仅在 Pages Preview 设置下列值，将示例地址换成真实的预览入口。保留浏览器同源调用，检查构建期未配置绕过 Pages 的直连地址。

   ```dotenv
   CD_API_UPSTREAM=https://api-preview.example.org
   CD_API_GROUPS=companion
   ```

5. **验收后再考虑生产。** 检查首题的题面、练习数据和动画。依次验证游客 L1 零请求、L2 规则与专题、错例重跑、登录临近过期、跨域同步、记忆开启与删除、原有进度保存和判题。通过代理时特别核对游客限流，Go 当前按连接来源区分访客，多位用户可能共用反代 IP。解决共享窗口问题后再开放较大的游客流量。确认供应商预算后才开启模型，并验证每条回复的实际引擎、P95 和降级率。

## Kafka 何时加入

只切 `companion` 时，现有 Pages 保存的练习不会进入 Go 的 `practice.run`。需要失败题选取时，先在 Preview 核对进度读写、Git 写回与登录续期，再单独安排 `progress` 迁移。开启 `LEARNING_EVENTS=1` 前准备好主题、发布进程和消费者。当前客户端支持 TLS 服务端校验。依赖 SASL 或客户端证书的集群还需配套适配。开发用单节点 Compose 不承担生产高可用。

## 失败时如何撤回

- Pages 只切了伴学组时，设 `CD_API_GROUPS=none` 并发布对应配置。若之前已有其他业务组，恢复原分组。**保留 `CD_API_UPSTREAM` 时不要把分组设为空**，空值会将所有受支持组交给 Go。若设置过浏览器直连，还需恢复对应构建配置。
- 模型异常时先关闭模型，保留规则和题库。Kafka 异常时观察 `cd-events -report -days 1` 中的积压、最老等待时间和消费回执，保留未发送的事件。进度存储发生迁移后必须先核对两边数据及 Git 写回状态，避免重复写入。

部署机制可参考 [Pages 预览](https://developers.cloudflare.com/pages/configuration/preview-deployments/)、[各环境的绑定](https://developers.cloudflare.com/pages/functions/bindings/)、[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/) 和 [Kubernetes 资源请求与限制](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/)。
