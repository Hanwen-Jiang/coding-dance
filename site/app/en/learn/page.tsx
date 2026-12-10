import type { Metadata } from "next";
import { JsonLd } from "@/components/json-ld";
import { TopicList } from "@/components/topic-list";
import {
  getSeoTopicsEn,
  languageAlternates,
  OG_IMAGE_EN_URL,
  SITE_NAME,
  SITE_URL,
} from "@/lib/seo-data";
import { LEARN_DESC_EN, LEARN_KEYWORDS_EN, LEARN_TITLE_EN } from "@/lib/seo-meta";

export const metadata: Metadata = {
  title: LEARN_TITLE_EN,
  description: LEARN_DESC_EN,
  keywords: LEARN_KEYWORDS_EN,
  alternates: {
    canonical: "/en/learn/",
    languages: languageAlternates("/learn/"),
  },
  openGraph: {
    url: "/en/learn/",
    title: `${LEARN_TITLE_EN} · ${SITE_NAME}`,
    description: LEARN_DESC_EN,
    images: [{ url: OG_IMAGE_EN_URL, width: 1200, height: 630, alt: LEARN_TITLE_EN }],
  },
  twitter: {
    card: "summary_large_image",
    title: `${LEARN_TITLE_EN} · ${SITE_NAME}`,
    description: LEARN_DESC_EN,
    images: [OG_IMAGE_EN_URL],
  },
};

export default function EnLearnPage() {
  const topics = getSeoTopicsEn();
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Problems", item: `${SITE_URL}/en/` },
        { "@type": "ListItem", position: 2, name: "Foundations", item: `${SITE_URL}/en/learn/` },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: LEARN_TITLE_EN,
      description: LEARN_DESC_EN,
      keywords: LEARN_KEYWORDS_EN.join(", "),
      url: `${SITE_URL}/en/learn/`,
      inLanguage: "en",
      numberOfItems: topics.length,
      isAccessibleForFree: true,
    },
  ];
  return (
    <>
      <JsonLd data={ld} />
      <TopicList initialData={{ topics }} />
    </>
  );
}
