import type { Metadata } from "next";

import { JsonLd } from "@/components/json-ld";
import { ProblemList } from "@/components/problem-list";
import { getSeoIndex, languageAlternates, OG_IMAGE_URL, SITE_DEFAULT_TITLE, SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/seo-data";
import { SITE_KEYWORDS_ZH } from "@/lib/seo-meta";

export const metadata: Metadata = {
  alternates: {
    canonical: "/",
    languages: languageAlternates("/"),
  },
  openGraph: {
    url: "/",
    title: SITE_DEFAULT_TITLE,
    description: SITE_DESCRIPTION,
    images: [{ url: OG_IMAGE_URL, width: 1200, height: 630, alt: SITE_DEFAULT_TITLE }],
  },
};

export default function Home() {
  const initialData = getSeoIndex();
  const schemas = [
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: SITE_NAME,
      alternateName: "CodingDance 交互式算法学习平台",
      url: `${SITE_URL}/`,
      description: SITE_DESCRIPTION,
      keywords: SITE_KEYWORDS_ZH.join(", "),
      inLanguage: "zh-CN",
      publisher: { "@type": "Organization", name: SITE_NAME, url: `${SITE_URL}/` },
    },
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      name: SITE_NAME,
      url: `${SITE_URL}/`,
      logo: `${SITE_URL}/icon-192.png`,
    },
  ];
  return (
    <>
      <JsonLd data={schemas} />
      <ProblemList initialData={initialData} />
    </>
  );
}
