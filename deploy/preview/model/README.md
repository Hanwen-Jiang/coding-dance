# 小步预览模型与一次性额度

这个入口只服务于 [受保护的预览工作台](https://step.codingdance-step-preview.pages.dev/p/3/)。生产站点不使用这批额度。

## 使用规则

- 此次批准的上限是 **20 次**，包括 1 次合成验收。没有按天重置。浏览器里的 L1 方向首问、身份检查、查余额、练习记录和内部回归不会调用模型。用户新发出的明确问答和深入提示才进入推理路径。输入可能包括题目、问题、代码、匹配的运行摘要和选中的错例。只有主动分享才带调试片段，账号记忆另行授权。
- 余额以模型入口接受的请求为准。按请求编号去重，在提交前先扣减。实际模型失败、返回内容被过滤、客户端超时或取消都可能消耗一次，系统不主动重试或退款。状态接口有短期缓存，回复旁显示的是该次预留后的余额。并发请求可能以不同顺序返回。
- 用完后，小步继续使用教材和本地规则。超额请求不会执行模型。网络不可用、余额暂时无法确认、语种不符、越级提示或无依据结论也可导致规则回退。`generation` 记录的是处理结果，不能用它代替额度账本或账单。

## 调用链

```text
单邮箱 Access → 独立 Pages 预览 → 业务 Access → Go API → gRPC → Step AI
                                                  ↓
                            只允许固定目标的 TLS 连接器
                                                  ↓
                 专用 Access 身份 → Worker → Durable Object 扣次
                                                  ↓
                              Workers AI 绑定 · Llama 3.3 70B
```

- `pages-entry.ts` 只放入预览包。转发头按白名单重建，只有预览专用的聊天与提示入口设置推理标记。普通浏览器字段、后台选题、集群演练和原站点都不会自动携带该标记。
- `index.mjs` 不开放 workers.dev 和版本预览地址，通过专用自定义域、Access 服务身份与单独的模型中继密钥接收请求。模型和上限固定。使用 Workers AI 原生绑定，Cloudflare 管理令牌不进入业务集群。外部请求不能指定其他模型或选择额度对象。
- 每一批授权使用一个固定的 Durable Object 名称。该对象只存已预留的请求编号与时间。原子语句使两个应用副本、并发调用和进程重启共用同一份持久计数。对象、命名空间和批次标识必须随升级保持不变。**重建计数器或追加额度需要新的明确授权。**
- 两台节点只共享一条专用模型出站路径。`connect.py` 只转发到固定模型域名的 TLS 字节流，不解密请求。若该节点或连接器不可用，页面回退到规则。站点访问与模型出站是两条不同链路。
- `STEP_PREVIEW_METERED=1` 在 Python 侧锁定对应模型和目标。Go 以 Protobuf 可选字段传回 `model_remaining`，保留最后一次的数字 0。`GET /v1/budget` 仅供持有专用身份的服务内部检查，不向浏览器公开。

## 部署与复查

1. 在 Cloudflare 先建立只接受该预览服务身份的专用 Access 应用，再使用项目中的 Wrangler 部署 `wrangler.jsonc`。Worker 的 `STEP_RELAY_KEY` 由机密管理系统提供。首部署须确认原有同名域与应用的归属。不要使用开发者账号的全权限令牌作为推理凭据。
2. Kubernetes 的 `step-ai-provider` 包含 `STEP_MODEL_BASE_URL`、`STEP_MODEL`、`STEP_MODEL_KEY`、`STEP_MODEL_ACCESS_ID`、`STEP_MODEL_ACCESS_SECRET`。前两项必须与 Worker 契约一致，后面三项仅限该服务，避免写入 Git、日志或普通 Helm 值。
3. 对于已有四阶段预览，按 [部署手册](../README.md) 的方式渲染 `data` 配置中的 `namespace-only` 网络策略，并渲染 `--section model-connector --model-ip <边缘节点解析出的目标 IPv4>`。目标变化时重新核对并更新。仅应用到 `coding-dance-preview`。连接器与应用镜像需先准备完毕。不得将数据服务的网络策略放宽为全网出站。
4. 在原有预览 Helm 配置上启用 `model.enabled=true` 和 `model.meteredPreview=true`，保留原有副本数、调度与 Kafka 参数。专用模式拒绝其他命名空间。预览的推理预算为 7 秒，单实例并发上限 2。关闭时两项一起改回 false，保留计数器。客户端不因模型关闭而重发请求。
5. 运行 `node deploy/preview/model/check.mjs`。它使用项目内 Miniflare 和模型替身，在临时目录验证匿名拒绝、并发、重放、失败扣减、进程重启、余额归零和超额拒绝。不会调用远程模型。`node deploy/preview/check-pages.mjs <预览包根目录>` 额外检查入口标记。不要为回归验证重复运行真实合成题。

参考 [Workers AI 绑定](https://developers.cloudflare.com/workers-ai/configuration/bindings/)、[结构化输出](https://developers.cloudflare.com/workers-ai/features/json-mode/)、[Durable Object 持久存储](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) 和 [Access 服务身份](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)。
