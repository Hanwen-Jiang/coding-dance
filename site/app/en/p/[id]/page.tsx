import type { Metadata } from "next";
import { JsonLd } from "@/components/json-ld";
import { ProblemView } from "@/components/problem-view";
import { levelLabel } from "@/lib/i18n-shared";
import { IDS } from "@/lib/ids";
import {
  getSeoProblemEn,
  languageAlternates,
  OG_IMAGE_EN_URL,
  SITE_NAME,
  SITE_URL,
} from "@/lib/seo-data";

export const dynamicParams = false;

export function generateStaticParams() {
  return IDS.map((id) => ({ id: String(id) }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const numId = Number(id);
  const p = getSeoProblemEn(numId);
  const lvl = p ? levelLabel(p.level, "en") : "Algorithm";
  const title = p
    ? `${p.id}. ${p.name} (${lvl}) - Visualization & Solutions`
    : `Problem #${id} - Visualization & Solutions`;
  const desc = p
    ? `${p.id}. ${p.name} (${lvl}, ${p.topic}): ${p.excerpt || "Step-by-step interactive visualization, layered hints, concise code, and complexity analysis."}`
    : `Problem #${id} interactive algorithm visualization, layered hints, and multi-language solutions.`;
  return {
    title,
    description: desc.slice(0, 165),
    alternates: {
      canonical: `/en/p/${id}/`,
      languages: languageAlternates(`/p/${id}/`),
    },
    openGraph: {
      url: `/en/p/${id}/`,
      title: `${title} · ${SITE_NAME}`,
      description: desc.slice(0, 165),
      images: [{ url: OG_IMAGE_EN_URL, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${title} · ${SITE_NAME}`,
      description: desc.slice(0, 165),
      images: [OG_IMAGE_EN_URL],
    },
  };
}

export default async function EnProblemPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const numId = Number(id);
  const p = getSeoProblemEn(numId);
  const name = p ? `${p.id}. ${p.name}` : `Problem #${id}`;
  const fallback = p
    ? {
        id: p.id,
        name: p.name,
        level: p.level,
        topic: p.topic,
        tier: p.tier,
        excerpt: p.excerpt,
        slug: p.slug,
        relatedTopics: p.relatedTopics,
      }
    : undefined;
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Problems", item: `${SITE_URL}/en/` },
        { "@type": "ListItem", position: 2, name, item: `${SITE_URL}/en/p/${id}/` },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "LearningResource",
      name,
      description: p?.excerpt || name,
      url: `${SITE_URL}/en/p/${id}/`,
      inLanguage: "en",
      educationalLevel: p ? levelLabel(p.level, "en") : "Intermediate",
      learningResourceType: "Interactive Visualization",
    },
  ];
  return (
    <>
      <JsonLd data={ld} />
      <ProblemView key={id} id={numId} seoFallback={fallback} />
    </>
  );
}
