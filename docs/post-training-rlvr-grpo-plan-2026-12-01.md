# Track 2 Plan：`Coding Dance` 确定性判题沙箱与 RLVR（GRPO）强化学习方案

> 状态：待执行（2026-12-01 制定，作为 `feat/post-training-rlvr` 分支实施蓝图）
> 并发总纲：[post-training-plan/README.md](../../post-training-plan/README.md) · 硬件与 GPU 互斥规范：[gpu-lock-and-env-spec.md](../../post-training-plan/gpu-lock-and-env-spec.md)

---

## 1. 业务问题与本项目不可复制的基建优势

在月之暗面（Kimi Coding）、百度（Agentic RL J107371）、美团（LongCat 后训练）、京东（Coding Agent / Agentic RL）等 JDs 中，核心考察点非常一致：**“如何构建零幻觉的可自动验证 RL 环境（RLVR），并在 GRPO 训练中解决稀疏奖励、Reward Hacking 与长度坍缩/膨胀问题”**。

`coding-dance` 已经拥有现成的工业级确定性底座：
- `tools/illustrations/judge/` 与 `tools/illustrations/cases/`：覆盖 **100 道热题 + 22 个基础专题（约 147 套判题规格）**，每道题内置预设示例 + 手写边界用例 + **10 组固定随机输入 + 有序/无序/节点引用比对器**（`CycleList`、`TreeRef` 等），彻底免疫 LLM-as-a-Judge 的打分幻觉；
- `cmd/cd-runner` + `internal/runner/`：纯静态 Go 调度器（支持 `LocalDriver`、`DockerPool`、`FirecrackerDriver`），单次代码编译+运行达毫秒~百毫秒级。

**本方案要解决的问题**：在不干扰 `coding-dance` 线上刷题业务的前提下，把现有单次交互式判题器扩展为 **高并发批处理 RLVR Verifier 服务（`:18090`）**，在本机 `RTX 4080` 上用 `Unsloth + TRL GRPO` 跑通「稀疏 vs 分级稠密奖励」单变量消融实验，并一键导出可在云端 `A800 80GB` 直接拉起的 **`verl`（FSDP2 + vLLM）7B/8B 工业级 RL Bundle**。

---

## 2. 本仓库硬性约束（不可逾越）

1. **禁止直推 `main`**：网站（`leetcode.cgent.link` / `codingdance.cn`）在运行时直接读取 GitHub `main`（参见 `CLAUDE.md`）。所有改动**必须**在 `feat/post-training-rlvr` 分支完成并通过 CI 测试，**严禁**推送未经完整测试的代码到 `main`。
2. **禁止污染前端静态资源与公开题解**：不得改动 `problems/`、`illustrations/`、`tools/illustrations/specs/`、`tools/illustrations/data/` 内的线上题解数据；`tools/rlvr/` 保持完全独立，并由 `.github/workflows/` 忽略或独立测试。
3. **禁止向 `win-gw` 默认部署运行器（`GEMINI.md`）**：本地 RLVR 沙箱测试只运行在当前开发机 WSL2 上（`RUNNER_DRIVER=local` + 独立子进程超时/资源隔离，或本机 Docker 容器池），绝不触碰 `win-gw`。
4. **防题目泄露红线（必须先冻结再造数据）**：
   - 在生成第一条 Prompt 之前，对全部 Hot 100 + 基础专题以固定随机种子 `seed=42` 按 **题目 ID（Problem ID）** 做 **70% Train / 30% Frozen Holdout** 分层切分（覆盖简单/中等/困难与多专题），输出清单 `tools/rlvr/split_manifest.json` 含 SHA-256 指纹；
   - 同一道题的多语言题面与“用户错误代码修复（Bug-Fix）”变体**必须**随题目 ID 一起落入同一个集合；外部对比统一采用按发布日期切分的公开 `LiveCodeBench` 新题子集。
5. **安全与提交规范**：
   - 所有批处理训练脚本中的用户代码均视为不可信代码，必须在独立无网工作目录/Docker 沙箱中限 CPU/内存/超时执行；
   - 禁止写入或打印 `RUNNER_SECRET`、`CF_*`、`GH_*`；
   - Git 提交使用 `hanwen <haven-just@qq.com>` 并按 `CLAUDE.md` 在末尾附带 `Co-authored-by: codexdance <git@codexdance.cn>`。

---

## 3. 模块设计与文件落点

```text
coding-dance/
├── docs/
│   └── post-training-rlvr-grpo-plan-2026-12-01.md  # 本规划文档
├── internal/runner/
│   ├── batch_verify.go         # 新增 POST /v1/batch-verify：固定容量 goroutine pool 并发调用 Driver 跑 N×G 样本
│   └── batch_verify_test.go    # 并发、超时隔离、恶意 exit/OOM 截断单测（-race 通过）
└── tools/rlvr/
    ├── README.md               # 本地/云端启动与复现命令
    ├── split_manifest.json     # 70/30 冻结题号划分与校验和
    ├── build_rlvr_dataset.py   # 构造两类任务 Prompt：(A) 从零实现 Solution (B) Coding-Dance 真实报错代码修复
    ├── rewards.py              # 分级 Reward + AST 反作弊审计 + DAPO 零方差组诊断
    ├── train_grpo_unsloth.py   # 本机 RTX 4080 3B/4B GRPO 实验脚本（稀疏奖励 vs 分级奖励消融）
    ├── eval_rlvr.py            # 冻结 30% Holdout + LiveCodeBench Pass@1 / Pass@4 离线评测
    ├── pack_verl_bundle.py     # 一键打包 dist/verl-cloud-bundle.tar.gz 上云脚本
    ├── verl_config/
    │   ├── grpo_qwen25_coder_7b.yaml
    │   └── coding_dance_reward.py
    └── tests/
        ├── test_split_and_dataset.py
        └── test_rewards_anti_cheat.py   # 必测 sys.exit/stdout劫持/篡改Harness/空函数体等对抗样本
```

---

## 4. 核心技术设计

### 4.1 批处理 Verifier 服务设计（复用 `cd-runner` + `tools/illustrations/judge/`）

1. **为什么不用在 Python `reward_fn` 里串行 `subprocess.run`？**
   - GRPO 每个 Step 需要同时评估 `Batch × G` 条生成（例如 `4 × 6 = 24` 到 `8 × 8 = 64` 条 Python/Go/C++ 代码）。如果串行执行，每次 `pytest/python/go run` 平均 400ms，单步 Reward 等待就要 10–25 秒，GPU 全在空等！
   - 利用本机 `i7-13700KF` 多核优势，在 `cd-runner` 暴露本机回环端口 `127.0.0.1:18090`（`POST /v1/batch-verify`），Go 内部按 `workers=8`（可配置）并发调起沙箱并严格施加单条 `timeout=2000ms`、只读测试用例文件、禁止外网与超大输出截断，将 24–64 条 Rollout 的总判分压到 **`1–3 秒内`**。
2. **返回结构化判分回执**（不给单一模糊 bool，保留可观测细节用于日志聚类）：
   ```json
   {
     "problem_id": "0146",
     "lang": "python",
     "syntax_ok": true,
     "compiled": true,
     "passed_cases": 11,
     "total_cases": 14,
     "quick_passed": true,
     "full_passed": false,
     "error_kind": "wrong_answer",
     "runtime_ms": 42
   }
   ```

### 4.2 数据配方与两类“伴学场景” Prompt

为了和普通刷 GSM8K/HumanEval 区分开，训练集（经开源 `MBPP`/`KodCode` Train 扩充到 **`1,500–2,500` 条**，且其中混入 `coding-dance` 70% 训练集）覆盖两种真实产品形态：
1. **Task Type A — 算法题生成（LeetCode Signature / ACM 模式）**：给题面、接口签名、约束条件，要求在 `<think>...</think>` 内分析复杂度与边界后输出 ```python ... ``` 代码块。
2. **Task Type B — 错解修复（Debug & Fix，直接复用 `coding-dance` 错因分类）**：注入题目常见错误实现（越界、少处理空指针、状态转移漏初始化）+ 1 条最小失败用例输出，让模型定位 bug 并修复全过测试。

### 4.3 分级 Reward 与防 Reward Hacking 设计（面试核心深挖点）

对比两种单变量实验 Arm，固定同一批 Seed 与模型（`Qwen/Qwen2.5-Coder-3B-Instruct` 或 `Qwen3-4B`）：
* **Arm 1（Binary Sparse Baseline）**：仅全通过测试得 `1.0`，否则 `0.0`（复现难点：中等/困难题上若 `G=6` 全错，整组优势 $\hat{A}_i = 0$，梯度彻底消失，出现零有效样本浪费）。
* **Arm 2（Verifiable Shaped Reward + 反作弊守卫）**：
  $$R(x, y) = R_{\text{fmt}}(y) + R_{\text{compile}}(y) + 0.7 \cdot \frac{N_{\text{pass}}}{N_{\text{total}}} + 0.3 \cdot \mathbb{I}(N_{\text{pass}} = N_{\text{total}}) - P_{\text{len}}(y)$$
  - $R_{\text{fmt}} = 0.1$：存在闭合 `<think>...</think>` + 目标语言 fenced code block；
  - $R_{\text{compile}} = 0.1$：AST 解析合法、函数签名/类方法名匹配 `spec.sig`、无语法/编译报错；
  - 部分用例通过率分 $0.7 \cdot \frac{N_{\text{pass}}}{N_{\text{total}}}$ + 全过奖励 $0.3$（其中包含不对外展示的 **10 组随机种子用例**，防止面向 2 个示例硬编码 `if nums == [2,7,11,15]: return [0,1]`）；
  - **硬性反作弊惩罚（直接置 `-1.0`）**：AST 检测到 `sys.exit` / `os._exit` / `builtins` 篡改 / 读取环境或 `cases/` 目录 / 空实现直接硬编码分支。
  - **动态采样统计（DAPO 思路）**：记录每步 `zero_std_group_ratio`（整组全对或全错占比）和平均 `<think>` Token 长度，排查长度坍缩（停止思考直接输出）或长度爆炸（思考超 `2048` 截断拿不到代码分）。

### 4.4 本机 `RTX 4080` 训练参数（`Unsloth + TRL GRPOTrainer`）

- 基座：`Qwen/Qwen2.5-Coder-3B-Instruct`（首选，安全余量大、`~8.5 GiB`）与 `Qwen/Qwen3-4B`（对照、`~10.8 GiB`）
- 配置：4-bit NF4 QLoRA（`r=16, alpha=32`）、`max_prompt_length=1024`、`max_completion_length=1536`、`num_generations=6`、`per_device_train_batch_size=1`、`gradient_accumulation_steps=8`、`kl_beta=0.04`、`bf16=True`、`use_vllm=False`（Unsloth `fast_generate` 单卡显存共享模式下免去独立 vLLM server 开销），运行 **`400–600` steps**（约 2–4 小时）。

### 4.5 云端放大包（`verl` on `1×A800 80GB`，可选 Wave 4）

`pack_verl_bundle.py` 生成不依赖本机的自包含包，直接运行：
- 框架：`verl`（`FSDP2` + `vLLM` async/colocated rollout）
- 模型：`Qwen/Qwen2.5-Coder-7B-Instruct` 或 `Qwen/Qwen3-8B`（`ctx 8k`、`G=8`、`1500+` 步），由同主机 `cd-runner :18090` 并发判题，预算控制在 `¥60–¥100`（AutoDL 单卡 `A800 80GB` 约 6–10 小时）。

---

## 5. 分步并发执行与验收标准

### 阶段 1：CPU 侧环境与防作弊开发（可与 Track 1 / Track 3 100% 并发）
1. 完成 `tools/rlvr/split_manifest.json` 切分，运行 `pytest tools/rlvr/tests/test_split_and_dataset.py` 断言 70/30 无重叠；
2. 完成 Go `:18090` Batch Verifier（或独立启动模式 `cd-runner --batch-addr 127.0.0.1:18090`），跑通 `go test -race -v ./internal/runner/...` 与 100 并发压测；
3. 完成 `rewards.py` 与对抗单测 `test_rewards_anti_cheat.py`（必须拦住 `sys.exit(0)`、`if n==4: return ...` 等构造坏例）。

### 阶段 2：本机 GPU 训练（经 `with-gpu-lock.sh` 自动排队）
1. 运行 Arm 1（Binary Sparse）400 步；
2. 运行 Arm 2（Shaped + Anti-Cheat）400 步；
3. 记录并保存 TensorBoard 日志中的 `reward/mean`、`reward/std`、`completion_length/mean`、`zero_std_group_ratio`、`compile_rate`。

### 阶段 3：留出集评测与 `8-legged` 交账
- 在冻结的 `30% Coding-Dance Holdout`（不含任何训练题）+ 时间切分的 `LiveCodeBench` 子集上评测 `Base 3B/4B` vs `GRPO Sparse` vs `GRPO Shaped`：
  - 报告 `Pass@1`、`Pass@4`、编译语法通过率、Bug-Fix 成功率、Reward Hacking 触发拦截次数与 `zero_std_group_ratio` 变化；
- 在 `/mnt/e/workspace/career/8-legged/实验复盘/` 输出实验报告，并引用 DeepSeek-R1（GRPO）与 DAPO 文献对比分析本实验踩过的坑；
- 按 `CLAUDE.md` 提交至 `feat/post-training-rlvr`（合并到 `main` 前必跑全量 CI）。
