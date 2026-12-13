import { usesBackend } from "./api-routes.ts";

// A same-origin Pages proxy remains the default. A separate origin can be selected at build time.
export const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim().replace(/\/+$/, "");
const groups = process.env.NEXT_PUBLIC_API_GROUPS;

export function apiUrl(path: string): string {
  return API_BASE && usesBackend(path, groups) ? API_BASE + path : path;
}

export function apiWsUrl(path: string): string {
  const target = apiUrl(path);
  if (target !== path) return target.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
  const proto = typeof window !== "undefined" && window.location.protocol === "https:" ? "wss:" : "ws:";
  const host = typeof window !== "undefined" ? window.location.host : "localhost";
  return proto + "//" + host + path;
}

export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const url = apiUrl(path);
  if (url === path) return fetch(path, init);
  return fetch(url, { ...init, credentials: init?.credentials ?? "include" });
}
