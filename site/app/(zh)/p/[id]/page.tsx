import type { Metadata } from "next";

import { JsonLd } from "@/components/json-ld";
import { ProblemView, type SeoProblemFallback } from "@/components/problem-view";
import { IDS } from "@/lib/ids";
import { getSeoProblem, languageAlternates, OG_IMAGE_URL, SITE_NAME, SITE_URL } from "@/lib/seo-data";
import {
  buildProblemDescZh,
  buildProblemKeywordsZh,
  problemFullTitleZh,
  problemTitleZh,
  SOLUTION_LANGUAGES,
} from "@/lib/seo-meta";

export const dynamicParams = false;

export function generateStaticParams() {
  return IDS.map((id) => ({ id: String(id) }));
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const numId = Number(id);
  const p = getSeoProblem(numId);
  if (!p) {
    return {
      title: `第 ${id} 题`,
      alternates: { canonical: `/p/${id}/`, languages: languageAlternates(`/p/${id}/`) },
    };
  }
  const title = problemTitleZh(p.id, p.name, p.level);
  const fullTitle = problemFullTitleZh(p.id, p.name, p.level);
  const description = buildProblemDescZh(p.id, p.name, p.level, p.topic, p.excerpt, p.lede);
  const keywords = buildProblemKeywordsZh(p.id, p.name, p.enName, p.topic);
  return {
    title,
    description,
    keywords,
    alternates: {
      canonical: `/p/${id}/`,
      languages: languageAlternates(`/p/${id}/`),
    },
    openGraph: {
      url: `/p/${id}/`,
      title: fullTitle,
      description,
      images: [{ url: OG_IMAGE_URL, width: 1200, height: 630, alt: `${p.id}. ${p.name} · ${SITE_NAME}` }],
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description,
      images: [OG_IMAGE_URL],
    },
  };
}

export default async function ProblemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const numId = Number(id);
  const p = getSeoProblem(numId);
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

  const description = p ? buildProblemDescZh(p.id, p.name, p.level, p.topic, p.excerpt, p.lede) : "";
  const keywords = p ? buildProblemKeywordsZh(p.id, p.name, p.enName, p.topic) : [];

  const schemas = p
    ? [
        {
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: SITE_NAME, item: `${SITE_URL}/` },
            { "@type": "ListItem", position: 2, name: `${p.id}. ${p.name}`, item: `${SITE_URL}/p/${id}/` },
          ],
        },
        {
          "@context": "https://schema.org",
          "@type": "LearningResource",
          name: `${p.id}. ${p.name}`,
          description,
          keywords: keywords.join(", "),
          about: p.topic,
          teaches: p.hints.map((h) => h.t),
          programmingLanguage: SOLUTION_LANGUAGES,
          url: `${SITE_URL}/p/${id}/`,
          educationalLevel: p.level,
          learningResourceType: "Algorithm Exercise",
          inLanguage: "zh-CN",
          isAccessibleForFree: true,
          provider: { "@type": "Organization", name: SITE_NAME, url: `${SITE_URL}/` },
        },
      ]
    : null;

  return (
    <>
      {schemas && <JsonLd data={schemas} />}
      <ProblemView key={id} id={numId} seoFallback={fallback} />
    </>
  );
}
