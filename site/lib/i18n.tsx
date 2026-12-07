"use client";

import { createContext, useContext } from "react";
import type { Locale } from "@/lib/i18n-shared";

export * from "@/lib/i18n-shared";

const LocaleCtx = createContext<Locale>("zh");

export function LocaleProvider({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  return <LocaleCtx.Provider value={locale}>{children}</LocaleCtx.Provider>;
}

export function useLocale(): Locale {
  return useContext(LocaleCtx);
}
