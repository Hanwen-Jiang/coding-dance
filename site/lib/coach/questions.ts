import questions from "../../../contracts/coach/questions.json" with { type: "json" };

// The browser, Pages, Go and the read-only study tools all use the same non-spoiler questions.
export function firstQuestion(id: number | string | undefined, locale: "zh" | "en" = "zh") {
  return (questions as Record<number, { zh: string; en: string }>)[Number(id)]?.[locale];
}
