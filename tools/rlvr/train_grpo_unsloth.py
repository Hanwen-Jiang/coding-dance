#!/home/hanwen/ml-lab/.venv-train/bin/python
"""Single-variable GRPO RLVR ablation on RTX 4080 using Unsloth + TRL.

Must be invoked via:
  ML_TRACK=track2-coding-dance /home/hanwen/ml-lab/bin/with-gpu-lock.sh \
    /home/hanwen/ml-lab/.venv-train/bin/python tools/rlvr/train_grpo_unsloth.py ...
"""

from __future__ import annotations

import argparse
import inspect
import json
import os
import random
import subprocess
import sys
import threading
import time
from pathlib import Path

os.environ.setdefault("HF_HOME", "/home/hanwen/ml-lab/hf-cache")
os.environ.setdefault("HUGGINGFACE_HUB_CACHE", "/home/hanwen/ml-lab/hf-cache/hub")
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

# Unsloth MUST be imported and patched before trl/transformers/peft
from unsloth import FastLanguageModel, PatchFastRL

PatchFastRL("GRPO", FastLanguageModel)

import pyarrow.parquet as pq
import torch
from datasets import Dataset
from trl import GRPOConfig, GRPOTrainer

RLVR_DIR = Path(__file__).resolve().parent
if str(RLVR_DIR) not in sys.path:
    sys.path.insert(0, str(RLVR_DIR))

from rewards import CodingDanceRewardEngine

DEFAULT_DATASET = Path("/home/hanwen/ml-lab/runs/track2-coding-dance/datasets/train.parquet")
DEFAULT_RUN_ROOT = Path("/home/hanwen/ml-lab/runs/track2-coding-dance")


def query_nvidia_used_mb() -> int:
    out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
        text=True,
    )
    return int(out.strip().splitlines()[0].strip())


class VramMonitor:
    def __init__(self, interval_s: float = 0.5) -> None:
        self.interval_s = interval_s
        self.samples_mb: list[int] = []
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                self.samples_mb.append(query_nvidia_used_mb())
            except Exception:
                pass
            self._stop.wait(self.interval_s)

    def __enter__(self) -> "VramMonitor":
        self.samples_mb.append(query_nvidia_used_mb())
        self._thread.start()
        return self

    def __exit__(self, *_: object) -> None:
        self._stop.set()
        self._thread.join(timeout=2.0)
        try:
            self.samples_mb.append(query_nvidia_used_mb())
        except Exception:
            pass

    @property
    def peak_mb(self) -> int:
        return max(self.samples_mb) if self.samples_mb else 0


def build_interleaved_dataset(
    parquet_path: Path,
    tokenizer: object,
    max_prompt_tokens: int,
    seed: int,
) -> Dataset:
    tbl = pq.read_table(parquet_path)
    rows = tbl.to_pylist()

    cd_rows: list[dict] = []
    ext_rows: list[dict] = []
    dropped_too_long = 0

    for row in rows:
        prompt = row["prompt"]
        if hasattr(tokenizer, "apply_chat_template"):
            try:
                toks = tokenizer.apply_chat_template(
                    prompt,
                    tokenize=True,
                    add_generation_prompt=True,
                    enable_thinking=False,
                )
            except TypeError:
                toks = tokenizer.apply_chat_template(
                    prompt,
                    tokenize=True,
                    add_generation_prompt=True,
                )
            if isinstance(toks, dict) and "input_ids" in toks:
                tok_len = len(toks["input_ids"])
            else:
                tok_len = len(toks)
        else:
            tok_len = len(str(prompt)) // 3

        if tok_len > max_prompt_tokens:
            dropped_too_long += 1
            continue

        rec = {
            "prompt": prompt,
            "problem_id": str(row["problem_id"]),
            "mode": str(row.get("mode", "leetcode")),
            "sig_json": str(row.get("sig_json", "")),
            "cases_json": str(row.get("cases_json", "")),
            "source": str(row.get("source", "")),
            "task_type": str(row.get("task_type", "")),
        }
        if rec["source"].startswith("coding_dance_"):
            cd_rows.append(rec)
        else:
            ext_rows.append(rec)

    rng = random.Random(seed)
    rng.shuffle(cd_rows)
    rng.shuffle(ext_rows)

    # Deterministic 1:1 interleave (then remaining external rows) so every window
    # contains balanced Coding-Dance (Task A + Task B) and external problems.
    interleaved: list[dict] = []
    i_cd, i_ext = 0, 0
    while i_cd < len(cd_rows) and i_ext < len(ext_rows):
        interleaved.append(cd_rows[i_cd])
        interleaved.append(ext_rows[i_ext])
        i_cd += 1
        i_ext += 1
    interleaved.extend(cd_rows[i_cd:])
    interleaved.extend(ext_rows[i_ext:])

    print(
        f"[dataset] Loaded {len(interleaved)} rows (cd={len(cd_rows)}, ext={len(ext_rows)}, "
        f"dropped_over_{max_prompt_tokens}tok={dropped_too_long})",
        flush=True,
    )
    return Dataset.from_list(interleaved)


def main() -> int:
    parser = argparse.ArgumentParser(description="Train GRPO RLVR with Unsloth + TRL")
    parser.add_argument("--reward-mode", choices=["sparse", "shaped"], required=True)
    parser.add_argument("--base-model", type=str, default="Qwen/Qwen2.5-Coder-3B-Instruct")
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    parser.add_argument("--run-name", type=str, required=True)
    parser.add_argument("--out-root", type=Path, default=DEFAULT_RUN_ROOT)
    parser.add_argument("--verifier-url", type=str, default="http://127.0.0.1:18090/v1/batch-verify")
    parser.add_argument("--max-steps", type=int, default=200)
    parser.add_argument("--num-generations", type=int, default=6)
    parser.add_argument("--max-prompt-tokens", type=int, default=1024)
    parser.add_argument("--max-completion-length", type=int, default=1024)
    parser.add_argument("--kl-beta", type=float, default=0.04)
    parser.add_argument("--learning-rate", type=float, default=5e-6)
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--lora-alpha", type=int, default=32)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    assert torch.cuda.is_available(), "CUDA GPU is required"

    run_dir = args.out_root / args.run_name
    ckpt_dir = run_dir / "checkpoints"
    lora_dir = run_dir / "lora_adapter"
    tb_dir = run_dir / "tb_logs"
    rollout_metrics_path = run_dir / "rollout_metrics.jsonl"
    summary_path = run_dir / "train_summary.json"
    history_path = run_dir / "trainer_log_history.json"

    for d in (run_dir, ckpt_dir, lora_dir, tb_dir):
        d.mkdir(parents=True, exist_ok=True)
    if rollout_metrics_path.exists():
        rollout_metrics_path.unlink()

    vram_before_mb = query_nvidia_used_mb()
    torch.cuda.reset_peak_memory_stats()
    t0 = time.monotonic()

    reward_engine = CodingDanceRewardEngine(
        reward_mode=args.reward_mode,
        verifier_url=args.verifier_url,
        timeout_ms=2000,
        total_ms=6000,
        memory_mb=512,
        num_generations=args.num_generations,
        metrics_jsonl_path=rollout_metrics_path,
    )

    try:
        with VramMonitor(interval_s=0.5) as vmon:
            from huggingface_hub import snapshot_download

            load_target = args.base_model
            if not Path(args.base_model).exists():
                mapped_4bit = f"unsloth/{args.base_model.split('/')[-1]}-bnb-4bit"
                try:
                    snapshot_download(repo_id=mapped_4bit, local_files_only=True)
                except Exception:
                    load_target = snapshot_download(repo_id=args.base_model, local_files_only=True)
                    print(
                        f"[model] Resolved {args.base_model} -> local snapshot {load_target} (on-the-fly 4-bit)",
                        flush=True,
                    )

            model, tokenizer = FastLanguageModel.from_pretrained(
                model_name=load_target,
                max_seq_length=args.max_prompt_tokens + args.max_completion_length,
                dtype=torch.bfloat16,
                load_in_4bit=True,
                local_files_only=True,
            )
            if tokenizer.pad_token is None:
                tokenizer.pad_token = tokenizer.eos_token
            tokenizer.padding_side = "left"

            model = FastLanguageModel.get_peft_model(
                model,
                r=args.lora_r,
                lora_alpha=args.lora_alpha,
                target_modules=[
                    "q_proj",
                    "k_proj",
                    "v_proj",
                    "o_proj",
                    "gate_proj",
                    "up_proj",
                    "down_proj",
                ],
                lora_dropout=0,
                bias="none",
                use_gradient_checkpointing="unsloth",
                random_state=args.seed,
            )

            dataset = build_interleaved_dataset(
                parquet_path=args.dataset,
                tokenizer=tokenizer,
                max_prompt_tokens=args.max_prompt_tokens,
                seed=args.seed,
            )

            cfg_sig = inspect.signature(GRPOConfig.__init__).parameters
            raw_cfg = {
                "output_dir": str(ckpt_dir),
                "logging_dir": str(tb_dir),
                "per_device_train_batch_size": 1,
                "gradient_accumulation_steps": args.num_generations,
                "steps_per_generation": args.num_generations,
                "num_generations": args.num_generations,
                "max_completion_length": args.max_completion_length,
                "max_steps": args.max_steps,
                "learning_rate": args.learning_rate,
                "lr_scheduler_type": "cosine",
                "warmup_steps": min(10, max(1, args.max_steps // 10)),
                "beta": args.kl_beta,
                "loss_type": "dapo",
                "epsilon": 0.2,
                "epsilon_high": 0.28,
                "mask_truncated_completions": True,
                "temperature": 0.9,
                "top_p": 0.95,
                "bf16": True,
                "optim": "paged_adamw_8bit",
                "dataloader_num_workers": 2,
                "shuffle_dataset": False,
                "remove_unused_columns": False,
                "use_vllm": False,
                "logging_steps": 1,
                "save_strategy": "no",
                "report_to": "tensorboard",
                "seed": args.seed,
            }
            filtered_cfg = {k: v for k, v in raw_cfg.items() if k in cfg_sig}
            training_args = GRPOConfig(**filtered_cfg)

            trainer_sig = inspect.signature(GRPOTrainer.__init__).parameters
            trainer_kwargs = {
                "model": model,
                "reward_funcs": reward_engine.make_trl_reward_fn(),
                "args": training_args,
                "train_dataset": dataset,
            }
            if "processing_class" in trainer_sig:
                trainer_kwargs["processing_class"] = tokenizer
            elif "tokenizer" in trainer_sig:
                trainer_kwargs["tokenizer"] = tokenizer

            trainer = GRPOTrainer(**trainer_kwargs)
            t_train_start = time.monotonic()
            train_output = trainer.train()
            train_elapsed_s = time.monotonic() - t_train_start

            model.save_pretrained(str(lora_dir))
            tokenizer.save_pretrained(str(lora_dir))
    finally:
        reward_engine.close()

    elapsed_s = round(time.monotonic() - t0, 2)

    adapter_cfg_path = lora_dir / "adapter_config.json"
    if adapter_cfg_path.exists():
        adapter_cfg = json.loads(adapter_cfg_path.read_text(encoding="utf-8"))
        resolved_base = adapter_cfg.get("base_model_name_or_path")
        adapter_cfg["base_model_name_or_path"] = args.base_model
        adapter_cfg_path.write_text(json.dumps(adapter_cfg, indent=2) + "\n", encoding="utf-8")
    else:
        resolved_base = args.base_model

    history_path.write_text(json.dumps(trainer.state.log_history, indent=2) + "\n", encoding="utf-8")

    rollouts: list[dict] = []
    if rollout_metrics_path.exists():
        rollouts = [json.loads(ln) for ln in rollout_metrics_path.read_text(encoding="utf-8").splitlines() if ln.strip()]

    peak_alloc_gib = round(torch.cuda.max_memory_allocated() / (1024**3), 3)
    peak_reserved_gib = round(torch.cuda.max_memory_reserved() / (1024**3), 3)
    peak_sys_vram_mb = vmon.peak_mb

    mean_zero_std = (
        round(sum(r.get("rlvr/zero_std_group_ratio", 0.0) for r in rollouts) / len(rollouts), 4)
        if rollouts
        else None
    )
    mean_compile = (
        round(sum(r.get("rlvr/compile_rate", 0.0) for r in rollouts) / len(rollouts), 4)
        if rollouts
        else None
    )
    mean_anti_cheat = (
        round(sum(r.get("rlvr/anti_cheat_rate", 0.0) for r in rollouts) / len(rollouts), 4)
        if rollouts
        else None
    )

    summary = {
        "run_name": args.run_name,
        "reward_mode": args.reward_mode,
        "base_model": args.base_model,
        "resolved_unsloth_base": resolved_base,
        "device_name": torch.cuda.get_device_name(0),
        "global_step": trainer.state.global_step,
        "max_steps": args.max_steps,
        "num_generations": args.num_generations,
        "kl_beta": args.kl_beta,
        "learning_rate": args.learning_rate,
        "seed": args.seed,
        "train_loss": round(float(train_output.training_loss), 4),
        "peak_allocated_gib": peak_alloc_gib,
        "peak_reserved_gib": peak_reserved_gib,
        "vram_before_mb": vram_before_mb,
        "vram_peak_total_mb": peak_sys_vram_mb,
        "vram_net_process_gib": round(max(0, peak_sys_vram_mb - vram_before_mb) / 1024, 3),
        "train_elapsed_seconds": round(train_elapsed_s, 2),
        "sec_per_step": round(train_elapsed_s / max(1, trainer.state.global_step), 2),
        "total_elapsed_seconds": elapsed_s,
        "rollout_calls": len(rollouts),
        "mean_zero_std_group_ratio": mean_zero_std,
        "mean_compile_rate": mean_compile,
        "mean_anti_cheat_rate": mean_anti_cheat,
        "lora_adapter_dir": str(lora_dir),
    }
    summary_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
