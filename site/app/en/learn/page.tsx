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

const TITLE = "Data Structures & Algorithms";
const DESC =
  "22 interactive guides covering fundamental data structures and classic algorithm templates with step-by-step visual walkthroughs and linked problems.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESC,
  alternates: {
    canonical: "/en/learn/",
    languages: languageAlternates("/learn/"),
  },
  openGraph: {
    url: "/en/learn/",
    title: `${TITLE} · ${SITE_NAME}`,
    description: DESC,
    images: [{ url: OG_IMAGE_EN_URL, width: 1200, height: 630, alt: TITLE }],
  },
  twitter: {
    card: "summary_large_image",
    title: `${TITLE} · ${SITE_NAME}`,
    description: DESC,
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
      name: TITLE,
      description: DESC,
      url: `${SITE_URL}/en/learn/`,
      inLanguage: "en",
      numberOfItems: topics.length,
    },
  ];
  return (
    <>
      <JsonLd data={ld} />
      <TopicList initialData={{ topics }} />
    </>
  );
}
