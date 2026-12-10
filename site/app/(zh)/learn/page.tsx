import type { Metadata } from "next";

import { JsonLd } from "@/components/json-ld";
import { TopicList } from "@/components/topic-list";
import { getSeoTopics, languageAlternates, OG_IMAGE_URL, SITE_NAME, SITE_URL } from "@/lib/seo-data";
import { LEARN_DESC_ZH, LEARN_KEYWORDS_ZH, LEARN_TITLE_ZH } from "@/lib/seo-meta";

export const metadata: Metadata = {
  title: LEARN_TITLE_ZH,
  description: LEARN_DESC_ZH,
  keywords: LEARN_KEYWORDS_ZH,
  alternates: {
    canonical: "/learn/",
    languages: languageAlternates("/learn/"),
  },
  openGraph: {
    url: "/learn/",
    title: `${LEARN_TITLE_ZH} · ${SITE_NAME}`,
    description: LEARN_DESC_ZH,
    images: [{ url: OG_IMAGE_URL, width: 1200, height: 630, alt: `${LEARN_TITLE_ZH} · ${SITE_NAME}` }],
  },
  twitter: {
    card: "summary_large_image",
    title: `${LEARN_TITLE_ZH} · ${SITE_NAME}`,
    description: LEARN_DESC_ZH,
    images: [OG_IMAGE_URL],
  },
};

export default function LearnPage() {
  const topics = getSeoTopics();
  const schemas = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: SITE_NAME, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: LEARN_TITLE_ZH, item: `${SITE_URL}/learn/` },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: LEARN_TITLE_ZH,
      description: LEARN_DESC_ZH,
      keywords: LEARN_KEYWORDS_ZH.join(", "),
      url: `${SITE_URL}/learn/`,
      inLanguage: "zh-CN",
      numberOfItems: topics.length,
      isAccessibleForFree: true,
    },
  ];
  return (
    <>
      <JsonLd data={schemas} />
      <TopicList initialData={{ topics }} />
    </>
  );
}
