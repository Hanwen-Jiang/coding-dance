import type { Metadata } from "next";
import { JsonLd } from "@/components/json-ld";
import { ProblemList } from "@/components/problem-list";
import {
  getSeoIndexEn,
  languageAlternates,
  OG_IMAGE_EN_URL,
  SITE_EN_DESCRIPTION,
  SITE_EN_TITLE,
  SITE_NAME,
  SITE_URL,
} from "@/lib/seo-data";
import { SITE_KEYWORDS_EN } from "@/lib/seo-meta";

export const metadata: Metadata = {
  title: { absolute: SITE_EN_TITLE },
  description: SITE_EN_DESCRIPTION,
  alternates: {
    canonical: "/en/",
    languages: languageAlternates("/"),
  },
  openGraph: {
    url: "/en/",
    title: SITE_EN_TITLE,
    description: SITE_EN_DESCRIPTION,
    images: [{ url: OG_IMAGE_EN_URL, width: 1200, height: 630, alt: SITE_EN_TITLE }],
  },
};

export default function EnHomePage() {
  const initialData = getSeoIndexEn();
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: SITE_NAME,
      url: `${SITE_URL}/en/`,
      inLanguage: "en",
      description: SITE_EN_DESCRIPTION,
      keywords: SITE_KEYWORDS_EN.join(", "),
      publisher: { "@type": "Organization", name: SITE_NAME, url: `${SITE_URL}/` },
    },
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      name: SITE_NAME,
      url: SITE_URL,
      logo: `${SITE_URL}/icon-192.png`,
    },
  ];
  return (
    <>
      <JsonLd data={ld} />
      <ProblemList initialData={initialData} />
    </>
  );
}
