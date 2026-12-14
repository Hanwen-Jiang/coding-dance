# CodingDance 受保护的独立预览

本目录用于内部验收。仅支持 `coding-dance-preview` 命名空间、独立 Pages 项目和单个演示账号。现网继续使用原有项目。**不要把演示登录、Git 替身、内网明文连接或预览 Secret 复制到生产。**

## 访问和数据范围

- [进入小步工作台](https://step.codingdance-step-preview.pages.dev/p/1/)，通过 Cloudflare Access 后可以直接练习。需要体验账号记忆时，点「登录」，再选「进入演示账号」。页面会说明演示身份和保存范围。这个流程不连接个人 GitHub。
- [打开 Grafana](https://step-metrics-preview.codingdance.cn/d/codingdance-step/2e15a6d)。Access 只允许与预览站相同的 Cloudflare 账号邮箱，Grafana 配置为内网只读查看。Prometheus 没有外网路由。事件和报警只在当前环境内展示，没有对外发送通知。
- 请在预览里只使用测试内容。演示账号的草稿、进度、题解和尝试记录持久化在本环境，账号记忆默认关闭且可删除。公开站点的任何用户库、登录令牌、进度仓和 KV 都没有复制进来。受保护的工作台已启用[一次性模型额度](model/README.md)，只在主动提问时提交允许的上下文。浏览器不持有模型凭据。
- 状态检查可用 `GET /api/companion/status`。方向首问在浏览器完成。主动请求问答或深入提示时，Go 经 gRPC 调用 Python。当前一批 20 次额度包含一次合成验收。每次接受的新请求在模型调用前扣减一次，额度耗尽时自动继续提供规则和题库提示。额度按批次跨副本共享，无每日重置。实际引擎与当次余额以回复标注为准，状态接口有短期缓存。

## 2026-12-14 的验收记录

| 阶段 | 实际检查 |
| --- | --- |
| 1. 基础服务 | Kubernetes 隔离命名空间、新的 PostgreSQL 17 + pgvector 和 Valkey。Go 与 Step 使用 TLS gRPC。导入 244 条双语教材。独立 Pages 分支别名和部署哈希地址都要求 Access 登录，后端入口仅接受专用服务身份 |
| 2. 小步 | 合成账号授权、二次求助引用记忆、删除及读回为空均通过。另有 3 次限额 Workers AI 合成请求，均返回 HTTP 200。模型适配器在本机执行，只接收经本地公开教材和题目核对过的提示。回放时两种笼统回答改由规则处理，未额外请求模型 |
| 3. 迁移和事件 | 通过内网 Git 协议替身导入旧进度、偏好和题解，保存草稿和错误尝试并写回。1 个错误尝试被两个消费组各统计一次，按失败活动选题通过 8/8，全库合成回归 800/800 |
| 4. 可用性 | Go 与 Step 各 2 副本，按版本分散到两个节点。真实 Kafka 暂停时积压 1 个练习事件，重启后两组汇总均从 1 增至 2，待发归零。两个数据库分别恢复到临时库并核对记录数。第一次滚动演练 23/24，修正调度和退出处理后连续两轮 24/24。限流跨副本各接受 15 条，第 31 条返回 429 |
| 可观测性 | Grafana 读取 Prometheus 中 2 个 Go、2 个 Step 和 2 个 Tunnel 目标。12 个面板、6 条本地告警规则。演练结束后检查所有目标在线，告警未触发 |

开启限额模型前有 14 个常驻 Pod。增加专用模型连接器后共 15 个，资源请求合计 1,420m CPU 和 2,160 MiB 内存。预览 PostgreSQL、Kafka、演示仓和 Prometheus 分别使用 4、4、1、3 GiB 的 local-path 卷。资源请求用于调度，不代表实际使用量。单实例 Postgres、Kafka、Redis、监控与本地卷仍有单点。两个应用副本不能实现整套系统的跨节点容灾。

## 当前模型授权

前述 3 条合成验证属于初次部署。此后仅对原有单邮箱 Access 保护的 Preview 新批准了一批 20 次真实推理。第 3 题的中文 L3 合成验收已通过，实际引擎为 `llm`。专用模型中继独立持有 Workers AI 绑定。演练脚本、内部状态检查、自动评测和本机 L1 方向首问都不会使用这批额度。模型访问身份至北京时间 2027-01-13 10:06 到期。身份轮换不能重置预算。

## 首次安装与再次发布

在有集群权限的管理终端、仓库根目录执行。安装和演练会改变预览资源。仓库内不包含任何线上机密。先确认 `kubectl` 与 `helm` 指向同一个预览集群，节点已能获取所需镜像。节点手工导入的镜像仅留在对应节点，本例没有上传公共镜像仓库。

1. 构建镜像。以下以 Linux amd64 为例。使用不可变版本名，在两台应用节点都准备好 Go、Python 镜像，数据节点还需 PostgreSQL、Valkey、Kafka、Prometheus、Grafana 及存储类的辅助镜像。连接器所在节点需能运行 cloudflared。

```bash
build_dir="$(mktemp -d)"
rev="$(git rev-parse --short=12 HEAD)"
for name in cd-api cd-events; do
  CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags='-s -w' -o "$build_dir/$name" "./cmd/$name"
done
cp -R problems "$build_dir/"
docker build -f deploy/preview/go.Dockerfile -t "coding-dance/go:$rev" "$build_dir"
docker build -f services/coach/Dockerfile -t "coding-dance/step-ai:$rev" .
```

2. 运行 `python3 deploy/preview/bootstrap.py --initialize-isolated-preview` 创建专用命名空间、合成登录身份、数据库角色凭据和短期服务证书。它不会接管已有的非本项目命名空间。脚本在完整初始化后可重跑，遇到部分资源缺失时需核对和恢复，不要直接覆盖已有密码。入口 Tunnel 对应 `preview-connector` Secret 的 `token` 需要由独立的 Cloudflare 配置提供。

3. 分阶段渲染和应用。先设置 `DATA_NODE`、`EDGE_NODE` 为对应 Kubernetes 节点主机名。`API_IMAGE` 为上一步构建的 Go 镜像引用，`STEP_REPOSITORY` 是 Python 镜像仓库名，`STEP_TAG` 是它的版本号。下列命令只针对测试环境。初次执行前请先核对 `kubectl config current-context`。

```bash
ns=coding-dance-preview
render_preview() {
  python3 deploy/preview/render.py --phase "$1" --section "$2" --replicas "$3" \
    --data-node "$DATA_NODE" --edge-node "$EDGE_NODE" --api-image "$API_IMAGE" \
    --origin https://step.codingdance-step-preview.pages.dev
}
deploy_step() {
  helm upgrade --install preview deploy/helm/step-ai -n "$ns" \
    -f deploy/helm/step-ai/values-preview.yaml \
    --set image.repository="$STEP_REPOSITORY" --set-string image.tag="$STEP_TAG" \
    --wait --timeout 5m "$@"
}
render_preview 1 data 1 | kubectl apply -f -
kubectl -n "$ns" rollout status deploy/preview-postgres
kubectl -n "$ns" rollout status deploy/preview-valkey
deploy_step
render_preview 1 api 1 | kubectl apply -f -
render_preview 2 fixture 1 | kubectl apply -f -
kubectl -n "$ns" rollout status deploy/preview-git
render_preview 2 api 1 | kubectl apply -f -
kubectl -n "$ns" rollout status deploy/preview-api
kubectl -n "$ns" exec -i deploy/preview-api -c preview-api -- python - memory < deploy/preview/verify.py
render_preview 3 broker 1 | kubectl apply -f -
kubectl -n "$ns" rollout status deploy/preview-kafka
kubectl -n "$ns" exec deploy/preview-kafka -- /opt/kafka/bin/kafka-topics.sh \
  --bootstrap-server preview-kafka:9092 --create --if-not-exists \
  --topic codingdance.learning.v1 --partitions 3 --replication-factor 1
kubectl -n "$ns" create secret generic step-ai-kafka \
  --from-literal=STEP_KAFKA_BROKERS=preview-kafka:9092 --dry-run=client -o yaml | kubectl apply -f -
render_preview 3 api 1 | kubectl apply -f -
render_preview 3 events 1 | kubectl apply -f -
deploy_step --set sampler.enabled=true --set sampler.tls=false --set sampler.group=preview-step-sampler-v1
kubectl -n "$ns" rollout status deploy/preview-api
kubectl -n "$ns" exec -i deploy/preview-api -c preview-api -- python - progress < deploy/preview/verify.py
render_preview 4 monitor 2 | kubectl apply -f -
render_preview 4 api 2 | kubectl apply -f -
deploy_step --set sampler.enabled=true --set sampler.tls=false --set sampler.group=preview-step-sampler-v1 \
  --set replicas=2 --set spreadAcrossNodes=true
```

4. 先建立 Access 策略再发布。演示入口与监控入口仅精确放行指定的账号邮箱。单独的后端域名只接受站点服务身份。为专属 Tunnel 配置以下路由，末尾默认 404。通过 `render_preview 4 edge 2 | kubectl apply -f -` 发布连接器。

| 入口 | 允许的路由与上游 |
| --- | --- |
| `*.codingdance-step-preview.pages.dev` | Pages 所有分支和哈希域名受 Access 保护。预览中间件只接受 `step` 别名 |
| `step-api-preview.codingdance.cn` | `/login/oauth/authorize` 对应 `preview-git:8080`。会话、演示回调、伴学、进度、练习、设置、题解对应 `preview-api:8788`。不暴露运维和同步管理接口 |
| `step-metrics-preview.codingdance.cn` | `preview-grafana:3000`。内网匿名 Viewer 只用于这个独立预览，公网访问由单邮箱 Access 身份控制 |

5. 在独立 Pages 项目的 Preview 配置 `CD_API_UPSTREAM`、`CD_API_GROUPS=companion,auth,progress`、`SITE_ORIGINS`、`GITHUB_REPO`、`GITHUB_BRANCH`、`TEMPLATE_REPO`、`PROGRESS_REPO`，使用专用 Secret 设置 `CD_API_ACCESS_ID` 与 `CD_API_ACCESS_SECRET`。不绑定真实用户 KV、OAuth、GitHub Token 和模型。使用 `reserved-production` 作为保留分支，仅上传 `step`。标准生产站点的 `wrangler.toml` 不参与此流程。脚本只在暂存目录替换教材读取与预览中间件，打包 273 份白名单内的已跟踪公开文件和题库 JSON。离线验证 100 题的双语题面和练习数据、22 个专题和 71 张引用图片，无需 GitHub 运行时额度。

```bash
(cd site && npm run build)
upload="$(mktemp -d)/preview"
python3 deploy/preview/prepare-pages.py "$upload"
node deploy/preview/check-pages.mjs "$upload"
wrangler="$PWD/site/node_modules/.bin/wrangler"
commit="$(git rev-parse HEAD)"
(cd "$upload/site" && "$wrangler" pages deploy out --project-name codingdance-step-preview \
  --branch step --commit-hash "$commit" --commit-message "Protected Preview")
```

## 第二个隧道连接器

首次上线后复查发现单连接器断开约 13 秒。预览已经在两个节点分别运行 Cloudflare Tunnel 连接器。第二个使用节点的 DNS 解析外部边缘地址，三个集群内的服务名通过 Kubernetes HostAliases 映射到本命名空间的 ClusterIP。这样无需修改集群级 DNS。主连接器重启演练期间，对服务身份保护的状态接口发出 28 次请求，全部为 200。这个结果只覆盖该次演练。

初次部署主入口、应用和 Grafana 后，执行下列命令。重新创建了 API、模拟 Git 或 Grafana Service 时也需执行，以重新获取地址。命令只更新专用预览网络策略、第二个连接器和监控配置，保留主入口。上线前检查两台主机各自具备运行 cloudflared 镜像及访问边缘网络的条件。参见 [Tunnel 副本](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-availability/) 和 [HostAliases](https://kubernetes.io/docs/tasks/network/customize-hosts-file-for-pods/)。

```bash
bash deploy/preview/secondary.sh --check
bash deploy/preview/secondary.sh --apply
```

## 日常验证

- `python3 deploy/preview/validate.py` 可在无集群的环境验证四阶段清单。
- `kubectl -n coding-dance-preview exec -i deploy/preview-api -c preview-api -- python - recover < deploy/preview/verify.py` 读取已有演示进度，检查登录和退出。
- `kubectl -n coding-dance-preview exec -i deploy/preview-api -c preview-api -- python - 2 < deploy/preview/smoke-metrics.py` 核对抓取目标、面板与告警。滚动发布后给 DNS 发现和指标采集留出刷新时间。
- `kubectl -n coding-dance-preview exec -i deploy/preview-git -- python - < deploy/preview/check-capacity.py` 验证两个 Go 副本共享 30 请求窗口。此命令与滚动演练使用同一个来源，间隔至少一分钟。
- `bash deploy/preview/rehearse.sh restore` 只创建、验证、移除演练临时库。`broker` 会短暂停止预览 Kafka、写入一条合成练习并恢复。`rollout` 会轮换两个应用的工作负载并持续发出 24 个合成 L2 请求。仅在专用预览没有其他测试人员操作时执行。

## 维护与回退

- 本次预览服务身份有效期至北京时间 **2027-01-13 02:25**，服务证书至 **2027-03-14 02:20**。在到期前轮换和复验，或下线本预览。轮换前不要删除旧身份。Grafana 面板与 Prometheus 规则由配置管理，预览不包含外部通知渠道。
- 数据服务使用预览独立本地卷，PostgreSQL、Valkey、Kafka 在隔离命名空间内使用明文，跨服务 gRPC 使用 TLS。生产需重新规划受管理的长期凭据、TLS、访问策略、备份、容量和高可用，不复用这个演示环境。
- 回退优先恢复前一版预览部署和镜像，保持 Access 策略生效。若停止预览，在确认演示数据保留范围后，先关流量和专用 Tunnel，再清理 DNS、预览发布、工作负载和凭据。不要将演示路径切到生产或自动删除卷。

参考 [Cloudflare Pages Preview](https://developers.cloudflare.com/pages/configuration/preview-deployments/)、[Access 服务身份](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)、[Kubernetes 拓扑分布](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)、[Grafana 配置管理](https://grafana.com/docs/grafana/latest/administration/provisioning/)。
