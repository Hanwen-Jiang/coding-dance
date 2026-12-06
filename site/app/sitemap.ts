import type { MetadataRoute } from "next";

import { IDS } from "@/lib/ids";
import { SITE_URL } from "@/lib/seo-data";
import { TOPIC_SLUGS } from "@/lib/topic-slugs";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    {
      url: `${SITE_URL}/`,
      lastModified: now,
      changeFrequency: "weekly",
      priority: 1.0,
    },
    {
      url: `${SITE_URL}/learn/`,
      lastModified: now,
      changeFrequency: "weekly",
      priority: 0.9,
    },
    ...IDS.map((id) => ({
      url: `${SITE_URL}/p/${id}/`,
      lastModified: now,
      changeFrequency: "monthly" as const,
      priority: 0.8,
    })),
    ...TOPIC_SLUGS.map((slug) => ({
      url: `${SITE_URL}/learn/${slug}/`,
      lastModified: now,
      changeFrequency: "monthly" as const,
      priority: 0.8,
    })),
  ];
}
