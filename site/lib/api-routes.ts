// Shared server/browser route ownership. Public content and Pages-only SSO helpers always stay on the site.
export type ApiGroup = "auth" | "progress" | "runner" | "companion";

export function apiGroup(path: string): ApiGroup | null {
  const pathname = path.split(/[?#]/, 1)[0];
  if (pathname === "/api/session" || /^\/api\/auth\/(?:login|install|callback|logout)$/.test(pathname)) return "auth";
  if (pathname === "/api/settings" || /^\/api\/(?:progress(?:\/|$)|solutions\/|sync\/)/.test(pathname)) return "progress";
  if (pathname === "/api/run" || pathname === "/api/dap" || pathname === "/api/admin/runner") return "runner";
  if (pathname.startsWith("/api/companion/")) return "companion";
  return null;
}

export function usesBackend(path: string, groups?: string) {
  const group = apiGroup(path);
  if (!group) return false;
  if (!groups?.trim()) return true; // preserve existing full-BFF deployments
  const selected = groups.split(",").map((s) => s.trim());
  return selected.includes("all") || selected.includes(group);
}
