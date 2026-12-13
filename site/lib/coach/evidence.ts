import type { Locale } from "../i18n-shared.ts";
import type { RunScope } from "../practice/record.ts";
import { formatPracticeInput, formatPracticeResult, starterHash } from "../practice/format.ts";
import type { PracticeCase, PracticeMode, PracticeProblem, PracticeRunResult, PracticeTrace } from "../practice/types.ts";
import type { FailedCaseContext, RunEvidence, TraceFact } from "./contract.ts";

export type RunReport = {
  result: PracticeRunResult;
  cases: PracticeCase[];
  code: string;
  unchecked: boolean;
  scope: RunScope;
  runId: string;
};

export type RecordedCase = { code: string; test: PracticeCase; trace: PracticeTrace | null; cancelled?: boolean };

export function caseKey(test: PracticeCase) {
  return starterHash(JSON.stringify([test.input, test.stdin, test.expected, test.stdout]));
}

// Compare actual snapshots before use. Short fingerprints are only for correlating UI actions and results.
export function traceWindow(trace: PracticeTrace, selected?: number): TraceFact[] {
  const steps = trace.steps;
  if (!steps.length) return [];

  const center = selected !== undefined ? Math.max(0, Math.min(selected, steps.length - 1)) : steps.length - 1;
  const start = Math.max(0, center - 3);
  return steps.slice(start, center + 1).map((s, i) => {
    const prev = steps[start + i - 1];
    const previous = new Map(prev?.fn === s.fn ? prev.vars : []);
    const changes: [string, string][] = [];
    for (const [k, v] of s.vars) {
      if (previous.get(k) !== v && changes.length < 4) changes.push([k.slice(0, 40), v.slice(0, 80)]);
    }
    return { step: start + i + 1, line: s.line, event: s.event, changes };
  });
}

export function evidenceFor(
  problem: PracticeProblem,
  mode: PracticeMode,
  locale: Locale,
  report: RunReport | null,
  code: string,
  selected?: number,
  recording?: RecordedCase | null,
  shareTrace = false,
  step?: number,
): {
  run?: RunEvidence;
  failed_case?: FailedCaseContext;
  test?: PracticeCase;
  resultIndex?: number;
  trace?: PracticeTrace;
  stale: boolean;
} {
  if (!report) return { stale: false };
  if (report.code !== code) return { stale: true };
  const { result, cases, unchecked, scope } = report;
  const passed = result.results.filter((row) => row.passed && !row.error).length;
  const complete = cases.length > 0 && result.results.length === cases.length;
  const failed = (i: number) => {
    const row = result.results[i];
    return !!row && !!cases[row.index] && !!(row.error || !row.passed);
  };
  const resultIndex = selected !== undefined && failed(selected) ? selected : result.results.findIndex((_, i) => failed(i));
  const verdict = result.cancelled
    ? "cancelled"
    : unchecked
      ? "unchecked"
      : resultIndex >= 0
        ? "failed"
        : complete
          ? "passed"
          : "incomplete";
  const run: RunEvidence = {
    run_id: report.runId,
    revision: starterHash(code),
    scope,
    passed,
    total: cases.length,
    verdict,
  };
  if (verdict !== "failed") return { run, stale: false };
  const picked = result.results[resultIndex],
    test = cases[picked.index];
  const trace =
    recording?.code === code && !recording.cancelled && recording.test === test
      ? (recording.trace ?? undefined)
      : picked.trace;
  run.case_id = caseKey(test);
  if (shareTrace && trace?.steps.length) {
    run.trace = traceWindow(trace, step);
    run.truncated = trace.truncated;
  }
  return {
    run,
    test,
    resultIndex,
    trace,
    stale: false,
    failed_case: {
      label:
        locale === "en"
          ? (scope === "sample" ? "Example " : scope === "custom" ? "Custom case " : "Case ") + (picked.index + 1)
          : test.label || "用例 " + (picked.index + 1),
      input: (mode === "acm" ? test.stdin : formatPracticeInput(problem, test)).slice(0, 600),
      expected: (mode === "acm" ? test.stdout : formatPracticeResult(problem, test.expected)).slice(0, 600),
      actual: (mode === "acm" ? picked.stdout : formatPracticeResult(problem, picked.actual)).slice(0, 600),
      error: picked.error?.slice(0, 800),
    },
  };
}
