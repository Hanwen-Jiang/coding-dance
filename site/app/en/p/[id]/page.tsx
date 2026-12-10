import type { Metadata } from "next";

import { JsonLd } from "@/components/json-ld";
import { ProblemView, type SeoProblemFallback } from "@/components/problem-view";
import { levelLabel } from "@/lib/i18n-shared";
import { IDS } from "@/lib/ids";
import { getSeoProblemEn, languageAlternates, OG_IMAGE_EN_URL, SITE_NAME, SITE_URL } from "@/lib/seo-data";
import {
  buildProblemDescEn,
  buildProblemKeywordsEn,
  problemFullTitleEn,
  problemTitleEn,
  SOLUTION_LANGUAGES,
} from "@/lib/seo-meta";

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
  if (!p) {
    return {
      title: `Problem #${id} – Solutions`,
      alternates: { canonical: `/en/p/${id}/`, languages: languageAlternates(`/p/${id}/`) },
    };
  }
  const lvl = levelLabel(p.level, "en");
  const title = problemTitleEn(p.id, p.name, lvl);
  const fullTitle = problemFullTitleEn(p.id, p.name, lvl);
  const desc = buildProblemDescEn(p.id, p.name, lvl, p.topic, p.excerpt, p.lede);
  const keywords = buildProblemKeywordsEn(p.id, p.name, p.topic);
  return {
    title,
    description: desc,
    keywords,
    alternates: {
      canonical: `/en/p/${id}/`,
      languages: languageAlternates(`/p/${id}/`),
    },
    openGraph: {
      url: `/en/p/${id}/`,
      title: fullTitle,
      description: desc,
      images: [{ url: OG_IMAGE_EN_URL, width: 1200, height: 630, alt: fullTitle }],
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description: desc,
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
  const lvl = p ? levelLabel(p.level, "en") : "Intermediate";
  const desc = p ? buildProblemDescEn(p.id, p.name, lvl, p.topic, p.excerpt, p.lede) : name;
  const keywords = p ? buildProblemKeywordsEn(p.id, p.name, p.topic) : [];

  const fallback: SeoProblemFallback | undefined = p
    ? {
        id: p.id,
        name: p.name,
        level: p.level,
        topic: p.topic,
        tier: p.tier,
        excerpt: p.excerpt,
        slug: p.slug,
        relatedTopics: p.relatedTopics,
        h1: p.h1,
        lede: p.lede,
        hints: p.hints,
        points: p.points,
        methods: p.methods,
        prev: p.prev,
        next: p.next,
        sameTopicProblems: p.sameTopicProblems,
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
      description: desc,
      keywords: keywords.join(", "),
      about: p?.topic ?? "Algorithms",
      teaches: p?.hints.map((h) => h.t) ?? [],
      programmingLanguage: SOLUTION_LANGUAGES,
      url: `${SITE_URL}/en/p/${id}/`,
      inLanguage: "en",
      educationalLevel: lvl,
      learningResourceType: "Interactive Visualization",
      isAccessibleForFree: true,
      provider: { "@type": "Organization", name: SITE_NAME, url: `${SITE_URL}/` },
    },
  ];
  return (
    <>
      <JsonLd data={ld} />
      <ProblemView key={id} id={numId} seoFallback={fallback} />
    </>
  );
}
