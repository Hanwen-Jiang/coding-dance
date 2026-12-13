"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api-base";
import { isRecord, type ConsentMode } from "@/lib/coach/contract";
import { localePath, useLocale } from "@/lib/i18n";
import { IDS } from "@/lib/ids";

type RecordRow = { id: number; requests: number; failures: number; category: string };
type AccountMemory = { enabled: boolean; rows: RecordRow[] };

function snapshot(raw: unknown): AccountMemory | null {
  if (!isRecord(raw) || typeof raw.enabled !== "boolean" || !Array.isArray(raw.records)) return null;
  const rows = raw.records.slice(0, 100).flatMap((r) =>
    isRecord(r) &&
    typeof r.problem_id === "number" &&
    IDS.includes(r.problem_id) &&
    typeof r.requests === "number" &&
    Number.isSafeInteger(r.requests)
      ? [
          {
            id: r.problem_id,
            requests: r.requests,
            failures: typeof r.failed_runs === "number" ? r.failed_runs : 0,
            category: typeof r.latest_category === "string" ? r.latest_category : "",
          },
        ]
      : [],
  );
  return { enabled: raw.enabled, rows };
}

export function AccountReview({ mode }: { mode: ConsentMode }) {
  const locale = useLocale(),
    en = locale === "en";
  const [data, setData] = useState<AccountMemory | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [failed, setFailed] = useState(false);
  const [renew, setRenew] = useState(false);
  const current = useRef<AbortController | null>(null);
  const actionClass =
    "rounded-md border border-separator bg-surface px-2 py-1 text-xs font-medium hover:text-accent disabled:opacity-50";
  const category: Record<string, string> = en
    ? {
        runtime: "Runtime error",
        timeout: "Timeout",
        wrong_answer: "Wrong answer",
        partial: "Partial tests",
        io: "I/O",
        passed: "Full pass",
        unverified: "No run",
      }
    : {
        runtime: "运行出错",
        timeout: "超时",
        wrong_answer: "答案错误",
        partial: "部分测试",
        io: "读写格式",
        passed: "全量通过",
        unverified: "未运行",
      };
  const request = async (method: "GET" | "PUT" | "DELETE") => {
    if (current.current || mode === "off") return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setFailed(false);
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await apiFetch("/api/companion/memory", {
        method,
        cache: "no-store",
        signal: controller.signal,
        ...(method === "PUT"
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ user_consented: true, consent_mode: mode }),
            }
          : {}),
      });
      if (current.current !== controller) return;
      if (method === "GET" && [404, 405, 501].includes(res.status)) {
        setUnavailable(true);
        return;
      }
      if (res.status === 409 || res.status === 401) {
        setData(null);
        setRenew(true);
        return;
      }
      if (!res.ok) throw Error();
      const next = snapshot(await res.json());
      if (!next) throw Error();
      if (current.current === controller) {
        setData(next);
        setConfirm(false);
      }
    } catch {
      if (current.current === controller) setFailed(true);
    } finally {
      clearTimeout(timer);
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    void request("GET");
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, []);
  if (unavailable) return null;
  return (
    <section className="flex flex-col gap-1.5 border-t border-separator pt-2" data-testid="account-review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{en ? "Account memory" : "账号学习记忆"}</span>
        {data && <span className="text-muted">{data.enabled ? (en ? "On" : "已开启") : en ? "Off" : "未开启"}</span>}
      </div>
      <p className="text-muted">
        {en
          ? "Save problem numbers, help counts, outcome categories and dates across devices. No code, questions or variable values. This is separate from the browser log."
          : "跨设备保存题号、求助次数、结果类别和日期，不保存代码、问题或变量值。与本机复练记录分开管理。"}
      </p>
      {renew && <span role="status">{en ? "Sign in again to use account memory." : "请重新登录后再使用账号记忆。"}</span>}
      {busy && <span role="status">{en ? "Updating…" : "正在更新…"}</span>}
      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <span>{en ? "Memory status unavailable." : "暂时无法确认账号记忆状态。"}</span>
          <button type="button" className={actionClass} onClick={() => void request("GET")}>
            {en ? "Refresh" : "重新读取"}
          </button>
        </div>
      )}
      {data?.enabled && (
        <div className="flex flex-col gap-1">
          {data.rows.length === 0 && <span>{en ? "No help requests saved yet." : "尚未保存求助记录。"}</span>}
          {data.rows.slice(0, 5).map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-2">
              <Link href={localePath("/p/" + r.id + "/", locale)} className="font-mono text-accent">
                #{r.id}
              </Link>
              <span>
                {category[r.category]} · {en ? "Requests" : "求助"} {r.requests} · {en ? "With failures" : "含错例"}{" "}
                {r.failures}
              </span>
            </div>
          ))}
        </div>
      )}
      {data && !busy && !failed && (
        <div className="flex flex-wrap items-center gap-2">
          {!data.enabled ? (
            <button className={actionClass} type="button" onClick={() => void request("PUT")}>
              {en ? "Enable account memory" : "同意并开启账号记忆"}
            </button>
          ) : confirm ? (
            <>
              <span>{en ? "Erase all saved account memory?" : "删除账号下全部学习记忆？"}</span>
              <button type="button" className={actionClass + " text-danger"} onClick={() => void request("DELETE")}>
                {en ? "Confirm deletion" : "确认删除"}
              </button>
              <button type="button" className={actionClass} onClick={() => setConfirm(false)}>
                {en ? "Cancel" : "取消"}
              </button>
            </>
          ) : (
            <>
              <button type="button" className={actionClass} onClick={() => void request("GET")}>
                {en ? "Refresh" : "刷新"}
              </button>
              <button type="button" className={actionClass} onClick={() => setConfirm(true)}>
                {en ? "Disable and erase" : "关闭并删除账号记忆"}
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
