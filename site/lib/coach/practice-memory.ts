import { starterHash } from "../practice/format.ts";
import type { Attempt, AttemptResult } from "../types.ts";
import type { Engine, RunEvidence } from "./contract.ts";
import { fullPass, isRecord } from "./contract.ts";

const resultCodes: Record<AttemptResult, string> = {
  通过: "accepted",
  答案错误: "wrong_answer",
  超时: "tle",
  运行出错: "runtime_error",
  思路不成立: "approach_blocked",
};

export function attemptsToSubmissions(attempts: Attempt[], topic: string, problemId: number) {
  return attempts.map((a) => {
    const status = resultCodes[a.result] ?? "unknown";
    return {
      problem_id: String(problemId),
      attempt_id: starterHash([a.source, a.submission || a.file, a.date, a.seq].join("|")),
      language: a.lang,
      status: status === "approach_blocked" ? "wrong_answer" : status,
      ...(status === "accepted" ? {} : { error_type: status }),
      tags: topic ? [topic] : [],
    };
  });
}

// Explicit opt-in, scoped to the current browser and signed-in profile. No code, errors or prompt text.
export type Drill = {
  id: number;
  seen: number;
  failures: number;
  lastError?: "answer" | "runtime" | "time";
  helped: number;
  solvedAfterHelp: number;
  independent: number;
  lastHelp?: number;
  due?: number;
};
type Stats = {
  opened: number;
  asked: number;
  replied: number;
  llm: number;
  rules: number;
  curriculum: number;
  verified: number;
};
export type PracticeMemory = { stats: Stats; drills: Drill[] };
export const emptyMemory = (): PracticeMemory => ({
  stats: { opened: 0, asked: 0, replied: 0, llm: 0, rules: 0, curriculum: 0, verified: 0 },
  drills: [],
});
export const memoryKey = (login?: string) => "hot100:step:review:v1:" + (login ? starterHash(login) : "guest");

export function readMemory(key: string): PracticeMemory | null {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!isRecord(data) || !Array.isArray(data.drills) || !isRecord(data.stats)) return null;
    const stats = emptyMemory().stats;
    for (const name of Object.keys(stats) as (keyof Stats)[]) {
      const value = data.stats[name];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) stats[name] = value;
    }
    return {
      stats,
      drills: data.drills
        .filter((d) => isRecord(d) && Number.isSafeInteger(d.id) && typeof d.seen === "number")
        .slice(-100) as Drill[],
    };
  } catch {
    return null;
  }
}

export type StudyEvent =
  | { kind: "opened" | "asked" | "study_help" }
  | { kind: "reply"; engine: Engine }
  | { kind: "run"; run: RunEvidence; error?: Drill["lastError"]; fixed: boolean; assisted: boolean };

const DAY = 86_400_000;
export function applyStudyEvent(prev: PracticeMemory, id: number, event: StudyEvent, now = Date.now()): PracticeMemory {
  const stats = { ...prev.stats };
  if (event.kind === "opened" || event.kind === "asked") {
    stats[event.kind]++;
    return { ...prev, stats };
  }
  const old = prev.drills.find((d) => d.id === id);
  const drill: Drill = old
    ? { ...old, seen: now }
    : { id, seen: now, failures: 0, helped: 0, solvedAfterHelp: 0, independent: 0 };
  if (event.kind === "study_help") {
    drill.lastHelp = now;
    drill.due = now + DAY;
  } else if (event.kind === "reply") {
    stats.replied++;
    if (event.engine === "curriculum") stats.curriculum++;
    if (event.engine === "llm") stats.llm++;
    if (event.engine === "context_coach") stats.rules++;
    drill.helped++;
    drill.lastHelp = now;
    drill.due = now + DAY;
  } else if (event.kind === "run") {
    if (event.fixed) {
      drill.solvedAfterHelp++;
      stats.verified++;
    }
    if (event.run.verdict === "failed") {
      drill.failures++;
      drill.lastError = event.error;
      drill.due = now + DAY;
    }
    if (fullPass(event.run) && !event.assisted && (!drill.lastHelp || now - drill.lastHelp >= DAY)) {
      drill.independent++;
      delete drill.due;
    }
  }
  return { stats, drills: [...prev.drills.filter((d) => d.id !== id), drill].slice(-100) };
}

export function dueDrills(memory: PracticeMemory, currentId: number, now = Date.now()) {
  return memory.drills
    .filter((d) => d.id !== currentId && d.due && d.due <= now)
    .sort((a, b) => a.due! - b.due!)
    .slice(0, 3);
}
