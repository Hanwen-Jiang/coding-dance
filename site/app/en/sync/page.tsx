import type { Metadata } from "next";

import { SyncApp } from "@/components/sync-app";

export const metadata: Metadata = {
  title: "Sync from LeetCode",
  robots: { index: false, follow: false },
};

export default function EnSyncPage() {
  return <SyncApp />;
}
