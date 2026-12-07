import type { Metadata } from "next";

import { JsonLd } from "@/components/json-ld";
import { ProblemView, type SeoProblemFallback } from "@/components/problem-view";
import { IDS } from "@/lib/ids";
import { getSeoProblem, languageAlternates, OG_IMAGE_URL, SITE_NAME, SITE_URL } from "@/lib/seo-data";

export const dynamicParams = false;

export function generateStaticParams() {
  return IDS.map((id) => ({ id: String(id) }));
}

function buildDescription(id: number, name: string, level: string, topic: string, excerpt: string): string {
  const prefix = `算法题「${id}. ${name}」（${level} · ${topic}）：`;
  const suffix = "提供逐步代码高亮动画、分层思路提示、6 语言标准题解与 15 语言在线运行调试。";
  const body = excerpt ? `${excerpt} ` : "";
  const full = `${prefix}${body}${suffix}`;
  return full.length <= 165 ? full : `${full.slice(0, 164)}…`;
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
  const title = `${p.id}. ${p.name}（${p.level}）- 动画图解与六语言题解`;
  const description = buildDescription(p.id, p.name, p.level, p.topic, p.excerpt);
  return {
    title,
    description,
    keywords: [p.name, `力扣 ${p.id}`, `LeetCode ${p.id}`, p.topic, "动画图解", "六语言题解", SITE_NAME],
    alternates: {
      canonical: `/p/${id}/`,
      languages: languageAlternates(`/p/${id}/`),
    },
    openGraph: {
      url: `/p/${id}/`,
      title: `${title} · ${SITE_NAME}`,
      description,
      images: [{ url: OG_IMAGE_URL, width: 1200, height: 630, alt: `${p.id}. ${p.name} · ${SITE_NAME}` }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${title} · ${SITE_NAME}`,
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
      }
    : undefined;

  const schemas = p
    ? [
        {
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: SITE_NAME, item: `${SITE_URL}/` },
            { "@type": "ListItem", position: 2, name: p.topic, item: `${SITE_URL}/` },
            { "@type": "ListItem", position: 3, name: `${p.id}. ${p.name}`, item: `${SITE_URL}/p/${id}/` },
          ],
        },
        {
          "@context": "https://schema.org",
          "@type": "LearningResource",
          name: `${p.id}. ${p.name}`,
          description: buildDescription(p.id, p.name, p.level, p.topic, p.excerpt),
          url: `${SITE_URL}/p/${id}/`,
          educationalLevel: p.level,
          learningResourceType: "Algorithm Exercise",
          inLanguage: "zh-CN",
          isAccessibleForFree: true,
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
