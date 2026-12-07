import type { MetadataRoute } from "next";

import { SITE_URL } from "@/lib/seo-data";

export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: [
        "/",
        "/api/problems",
        "/api/problem/",
        "/api/topics",
        "/api/topic/",
        "/api/practice/",
        "/api/raw/",
        "/api/en/",
      ],
      disallow: ["/api/", "/welcome/", "/sync/", "/_r2/"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
