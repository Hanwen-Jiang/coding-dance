# 部署小步内部服务

此 Chart 只管理 Python 伴学服务、题库导入、过期数据清理和可选 Kafka 选题进程。Go API、PostgreSQL 17 与 pgvector、Redis 和 Kafka 由现有环境提供。默认只建 ClusterIP，无公开入口。需要 Kubernetes 1.27 以上。

[首发分配与回退方案](../../../docs/step-rollout.md)列出了各组件的资源建议和发布顺序。独立预览命名空间可叠加 `values-preview.yaml`，只启一个伴学副本，关闭外部模型与 Kafka 选题。

## 准备

从仓库根构建私有镜像。使用经验证的版本标签或由仓库强制不可变的提交标签。构建参数中不传入凭据。镜像按 [uv 的 Docker 部署方式](https://docs.astral.sh/uv/guides/integration/docker/) 使用锁文件，运行身份为 `10001:10001`。构建上下文由 `services/coach/Dockerfile.dockerignore` 限制。

```bash
docker build -f services/coach/Dockerfile -t codingdance-step:0.1.0 .
helm lint --strict deploy/helm/step-ai
helm template preview deploy/helm/step-ai --set sampler.enabled=true --set model.enabled=true
```

通过现有的机密管理系统在目标命名空间准备以下 Secret。Chart 只引用名称和键。数据库 DSN 建议使用验证服务端身份的 TLS，按实际环境提供根证书。密钥勿写入 values、构建参数或版本库。

| 默认 Secret | 数据键 | 使用者 |
| --- | --- | --- |
| `step-ai-migration` | `STEP_DATABASE_URL`，可选 `STEP_RUNTIME_DB_ROLE` | 安装或升级前的 Job。允许建 schema 和表。若无安装扩展权限，请 DBA 提前安装 vector。可指定已存在的运行角色，由导入事务授予数据权限 |
| `step-ai-runtime` | `STEP_DATABASE_URL`、`STEP_SERVICE_TOKEN`，可选 `STEP_METRICS_TOKEN` | 运行角色使用独立连接串，服务端和 Go 共享内部令牌。建议单独设置只读的抓取令牌 |
| `step-ai-tls` | `tls.crt`、`tls.key` | HTTP 与 gRPC 共用。服务证书 SAN 必须包含 Go 使用的 DNS 名称 |
| `step-ai-provider` | `STEP_MODEL_BASE_URL`、`STEP_MODEL`、`STEP_MODEL_KEY` | 仅在 `model.enabled=true` 时引用。专用预览开启 `model.meteredPreview=true` 时还需 `STEP_MODEL_ACCESS_ID` 和 `STEP_MODEL_ACCESS_SECRET`，详见[一次性额度](../../preview/model/README.md) |
| `step-ai-kafka` | `STEP_KAFKA_BROKERS` | 仅在 `sampler.enabled=true` 时引用。独立组默认验证 broker 证书，私有 CA 可在 `sampler.caSecret` 指定含 `ca.crt` 的 Secret |

## 发布与回退

先按 [Helm 生命周期钩子](https://helm.sh/docs/topics/charts_hooks/) 完成导入 Job，再启动新服务副本。迁移连接和服务连接必须指向同一个数据库。第一次上线建议先在测试命名空间使用无模型配置，确认证书、指标、规则回答、账号删除、回滚，再按需要配置模型或选题消费组。预览清单可在不连接集群的情况下生成。

```bash
helm template preview deploy/helm/step-ai \
  --namespace learning \
  --set image.repository=registry.example.org/codingdance/step \
  --set-string image.tag=preview-001
```

以 release `preview` 为例，Go 端可配置 `STEP_GRPC_ADDR=preview-step-ai.learning.svc:8811`。私有 CA 配合 `STEP_GRPC_CA_FILE`，同名的 `STEP_SERVICE_TOKEN` 需与服务端保持一致。可选 `STEP_MEMORY_KEY` 仅交给 Go。代理、服务发现与证书需支持 HTTP/2 和 gRPC。启用前先核对 [gRPC 身份验证与 TLS](https://grpc.io/docs/guides/auth/)。

- 默认 2 个 API 副本。副本数大于 1 时启用 PodDisruptionBudget。多节点可用时按需开启 `spreadAcrossNodes=true`，滚动发布根据 `pod-template-hash` 对每个版本单独计算分布，退出前预留 6 秒供路由更新。每实例有独立连接池和并发预算，扩容时同时检查数据库最大连接数、模型额度与 Kafka 分区数。就绪探针检查当前题库版本，存活探针只看进程。
- 按命名空间的网络策略限制 8811 的调用者和 8810 的运维访问。指标按 Pod 抓取 `https://<Pod>:8810/metrics`，使用与证书匹配的服务名称以及独立抓取令牌。可导入 [Grafana 面板](../../observability/step.json)。未连接数据源时图表为空。
- 默认北京时间 04:15 运行 [清理 CronJob](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/)，禁止任务重叠。清理旧记录前核对保留期。无 Kafka 的环境可一直关闭 sampler。只有开启保存链路，才有可供抽样的练习事件。
- 更新 Secret、服务端证书或 CA 后滚动重启对应进程。回退可先把 Pages 的 `companion` 组指回旧路径，再恢复前一镜像。旧版索引保留，部署脚本不会删除业务数据。变更数据库列定义时应另做向后兼容迁移。
- Chart 不创建数据库角色、broker、主题、镜像仓库、网络策略或证书。默认连接方式只涵盖服务端 TLS，依赖 SASL 或双向证书的 Kafka 集群需先接入对应客户端配置。
