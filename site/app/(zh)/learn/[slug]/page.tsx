import type { Metadata } from "next";

import { JsonLd } from "@/components/json-ld";
import { TopicView } from "@/components/topic-view";
import { getSeoTopic, languageAlternates, OG_IMAGE_URL, SITE_NAME, SITE_URL } from "@/lib/seo-data";
import { TOPIC_SLUGS } from "@/lib/topic-slugs";
import { TOPIC_KIND } from "@/lib/types";

export const dynamicParams = false;

export function generateStaticParams() {
  return TOPIC_SLUGS.map((slug) => ({ slug }));
}

function buildTopicDescription(name: string, lede: string, sectionsCount: number, relatedCount: number): string {
  const extra = `共 ${sectionsCount} 个小节，含逐步高亮动画与六语言标准代码，并关联 ${relatedCount} 道经典算法练习题。`;
  const full = `${name}：${lede} ${extra}`;
  return full.length <= 165 ? full : `${full.slice(0, 164)}…`;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const t = getSeoTopic(slug);
  if (!t) {
    return {
      title: "基础专题",
      alternates: { canonical: `/learn/${slug}/`, languages: languageAlternates(`/learn/${slug}/`) },
    };
  }
  const title = `${t.name} - 数据结构与算法基础动画讲解`;
  const description = buildTopicDescription(t.name, t.lede, t.sections.length, t.related.length);
  return {
    title,
    description,
    keywords: [t.name, TOPIC_KIND[t.kind].label, "数据结构与算法", "算法动画演示", "六语言题解", SITE_NAME],
    alternates: {
      canonical: `/learn/${slug}/`,
      languages: languageAlternates(`/learn/${slug}/`),
    },
    openGraph: {
      url: `/learn/${slug}/`,
      title: `${title} · ${SITE_NAME}`,
      description,
      images: [{ url: OG_IMAGE_URL, width: 1200, height: 630, alt: `${t.name} · ${SITE_NAME}` }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${title} · ${SITE_NAME}`,
      description,
      images: [OG_IMAGE_URL],
    },
  };
}

export default async function TopicPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const t = getSeoTopic(slug);
  const schemas = t
    ? [
        {
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: SITE_NAME, item: `${SITE_URL}/` },
            { "@type": "ListItem", position: 2, name: "数据结构与算法基础", item: `${SITE_URL}/learn/` },
            { "@type": "ListItem", position: 3, name: t.name, item: `${SITE_URL}/learn/${slug}/` },
          ],
        },
        {
          "@context": "https://schema.org",
          "@type": "LearningResource",
          name: t.name,
          description: buildTopicDescription(t.name, t.lede, t.sections.length, t.related.length),
          url: `${SITE_URL}/learn/${slug}/`,
          learningResourceType: "Tutorial",
          inLanguage: "zh-CN",
          isAccessibleForFree: true,
        },
      ]
    : null;

  return (
    <>
      {schemas && <JsonLd data={schemas} />}
      <TopicView key={slug} slug={slug} seoFallback={t ?? undefined} />
    </>
  );
}
