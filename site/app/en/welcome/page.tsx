import type { Metadata } from "next";

import { Onboarding } from "@/components/onboarding";

export const metadata: Metadata = {
  title: "Set up Progress Repo",
  robots: { index: false, follow: false },
};

export default function EnWelcomePage() {
  return <Onboarding />;
}
