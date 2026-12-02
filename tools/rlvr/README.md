# Coding Dance RLVR (GRPO) Toolchain

Deterministic verifiable coding reinforcement learning environment built on `coding-dance`'s 100 Hot problems + 52 Topic sections (`152` total judge units) and `cd-runner`.

## Architecture

1. **Frozen 70/30 Anti-Contamination Split (`split_manifest.json`)**
   - Stratified by difficulty (`简单/中等/困难`) & topic with equivalence-cluster locking so shared Hot 100 / Topic problems (`twoSum`, `subsets`, `permute`, `buildTree`, `inorderTraversal`, `findKthLargest`, `Trie`, `findOrder`, `slidingWindow`, `sortArray`) never straddle train and holdout.
   - `106` Train (`70` Hot + `36` Topic) / `46` Frozen Holdout (`30` Hot + `16` Topic).
2. **High-Concurrency Batch Verifier (`127.0.0.1:18090`, `internal/runner/batch_verify.go`)**
   - Standalone `cd-runner --batch-addr 127.0.0.1:18090` mode staging harness code read-only on `/tmp` ext4, holding expected outputs in memory, stripping parent secrets, and enforcing `prlimit` memory limits + process-group timeout kills.
3. **Layered Reward + AST Anti-Cheat (`rewards.py`)**
   - **Arm 1 (`sparse`)**: `1.0` iff `full_passed`, else `0.0`.
   - **Arm 2 (`shaped`)**: `0.1 * fmt_ok + 0.1 * compile_ok + 0.7 * (passed/total) + 0.3 * full_pass - length_penalty`, with `-1.0` hard penalty on AST/runtime cheating (`sys.exit`, `os._exit`, forbidden imports, harness spoofing, hardcoded case branches).

## Local Reproduction Commands

```bash
# 1. Run Go -race unit & 100-item stress tests
export PATH="/usr/local/go/bin:$HOME/.local/bin:$PATH"
go test -race -v ./internal/runner/...

# 2. Build static cd-runner & start :18090 batch verifier
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" \
  -o /home/hanwen/ml-lab/runs/track2-coding-dance/bin/cd-runner ./cmd/cd-runner
/home/hanwen/ml-lab/runs/track2-coding-dance/bin/cd-runner \
  --batch-addr 127.0.0.1:18090 --batch-workers 8 --batch-memory-mb 512 &

# 3. Build datasets & run Python anti-cheat/split tests
/home/hanwen/ml-lab/.venv-train/bin/python tools/rlvr/build_rlvr_dataset.py
/home/hanwen/ml-lab/.venv-train/bin/python -m pytest tools/rlvr/tests -v

# 4. Run single-variable GRPO ablation under GPU lock (RTX 4080)
ML_TRACK=track2-coding-dance /home/hanwen/ml-lab/bin/with-gpu-lock.sh \
  /home/hanwen/ml-lab/.venv-train/bin/python tools/rlvr/train_grpo_unsloth.py \
  --reward-mode sparse --max-steps 150 --run-name arm1-sparse

ML_TRACK=track2-coding-dance /home/hanwen/ml-lab/bin/with-gpu-lock.sh \
  /home/hanwen/ml-lab/.venv-train/bin/python tools/rlvr/train_grpo_unsloth.py \
  --reward-mode shaped --max-steps 150 --run-name arm2-shaped

# 5. Evaluate Base vs GRPO-Sparse vs GRPO-Shaped via vLLM :18000
ML_TRACK=track2-coding-dance /home/hanwen/ml-lab/bin/with-gpu-lock.sh \
  /home/hanwen/ml-lab/.venv-vllm/bin/python tools/rlvr/eval_rlvr.py

# 6. Export self-contained 1xA800 80GB cloud bundle
/home/hanwen/ml-lab/.venv-train/bin/python tools/rlvr/pack_verl_bundle.py
```

## Cloud `1xA800 80GB` Launch (`verl`)

```bash
tar -xzf verl-cloud-bundle.tar.gz && cd verl-cloud-bundle
# Optional: AUTODL_SHUTDOWN_ON_EXIT=1 MAX_HOURS=8 MODEL_PATH=Qwen/Qwen2.5-Coder-7B-Instruct ./run_cloud_a800.sh
./run_cloud_a800.sh
```
