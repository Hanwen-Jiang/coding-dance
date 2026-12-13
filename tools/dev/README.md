# Local resource preview

Run from `site/`:

```powershell
npm run build
npm run preview:local
```

The preview opens on `http://127.0.0.1:8788`. Its read-only resource adapter listens on `127.0.0.1:8790` and serves the current checkout's `studyplan/`, `problems/`, `illustrations/`, and `tools/illustrations/data/`. Local viewing does not consume GitHub's unauthenticated API quota. The binding only applies to this preview process; production settings and GitHub login/progress routes are unchanged. Stop the command with Ctrl+C to stop its own server and child process.

`npm run dev:resources` runs the resource adapter separately when required. It supports only GET requests, excludes hidden files and paths outside the resource allowlist, and rejects traversal and symlink escapes. It never writes files.

## 独立后端联调

已构建站点且主机具备 PostgreSQL 和 pgvector、Redis、Go、Python 与 uv 时，从仓库根运行 `tools/dev/backend.sh preview`。加上 `--check` 做接口自检，加上 `--browser` 则执行浏览器回归。两种检查模式结束后都会回收本次启动的服务。详见[免 Docker 预览](../../services/coach/README.md#免-docker-预览)。

[服务分组及启动说明](../../docs/backend-and-jd.md)列出了 PostgreSQL、Redis 和 Kafka 的 Compose 启动方法。已有 Go 服务时可在 site 目录执行 `CD_LOCAL_API=http://127.0.0.1:8798 CD_API_GROUPS=companion npm run preview:local`，仅将伴学请求转发到本机 API。

从仓库根分别执行 `tools/dev/backend.sh up` 和 `tools/dev/backend.sh ai-init`，再分别启动 `ai`、`api-ai` 和 `CD_API_GROUPS=companion tools/dev/backend.sh web`。需要选题消费时另启 `events` 和 `ai-consumer`。开发容器替代方式及全链路复测见[小步服务说明](../../services/coach/README.md)。`check-step-sampler.py` 仅用于全新 CI Compose 测试库，使用由 Go 测试创建的主题。
