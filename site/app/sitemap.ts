import type { MetadataRoute } from "next";

import { IDS } from "@/lib/ids";
import { languageAlternates, SITE_URL } from "@/lib/seo-data";
import { TOPIC_SLUGS } from "@/lib/topic-slugs";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const paths: { path: string; freq: "weekly" | "monthly"; priority: number }[] = [
    { path: "/", freq: "weekly", priority: 1.0 },
    { path: "/learn/", freq: "weekly", priority: 0.9 },
    ...IDS.map((id) => ({ path: `/p/${id}/`, freq: "monthly" as const, priority: 0.8 })),
    ...TOPIC_SLUGS.map((slug) => ({ path: `/learn/${slug}/`, freq: "monthly" as const, priority: 0.8 })),
  ];

  const entries: MetadataRoute.Sitemap = [];
  for (const item of paths) {
    const languages = languageAlternates(item.path);
    const enPath = item.path === "/" ? "/en/" : `/en${item.path}`;
    entries.push({
      url: `${SITE_URL}${item.path}`,
      lastModified: now,
      changeFrequency: item.freq,
      priority: item.priority,
      alternates: { languages },
    });
    entries.push({
      url: `${SITE_URL}${enPath}`,
      lastModified: now,
      changeFrequency: item.freq,
      priority: item.priority,
      alternates: { languages },
    });
  }
  return entries;
}
