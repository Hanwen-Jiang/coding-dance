import type { Metadata } from "next";

import { JsonLd } from "@/components/json-ld";
import { TopicView } from "@/components/topic-view";
import { getSeoTopicDetail, languageAlternates, OG_IMAGE_URL, SITE_NAME, SITE_URL } from "@/lib/seo-data";
import {
  buildTopicDescZh,
  buildTopicKeywordsZh,
  SOLUTION_LANGUAGES,
  topicFullTitleZh,
  topicTitleZh,
} from "@/lib/seo-meta";
import { TOPIC_SLUGS } from "@/lib/topic-slugs";
import { TOPIC_KIND } from "@/lib/types";

export const dynamicParams = false;

export function generateStaticParams() {
  return TOPIC_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const t = getSeoTopicDetail(slug);
  if (!t) {
    return {
      title: "基础专题",
      alternates: { canonical: `/learn/${slug}/`, languages: languageAlternates(`/learn/${slug}/`) },
    };
  }
  const kindLabel = TOPIC_KIND[t.kind].label;
  const title = topicTitleZh(t.name);
  const fullTitle = topicFullTitleZh(t.name);
  const description = buildTopicDescZh(t.name, kindLabel, t.lede, t.sections.length, t.related.length);
  const keywords = buildTopicKeywordsZh(
    t.name,
    kindLabel,
    t.sections.map((s) => s.t),
  );
  return {
    title,
    description,
    keywords,
    alternates: {
      canonical: `/learn/${slug}/`,
      languages: languageAlternates(`/learn/${slug}/`),
    },
    openGraph: {
      url: `/learn/${slug}/`,
      title: fullTitle,
      description,
      images: [{ url: OG_IMAGE_URL, width: 1200, height: 630, alt: `${t.name} · ${SITE_NAME}` }],
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description,
      images: [OG_IMAGE_URL],
    },
  };
}

export default async function TopicPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const t = getSeoTopicDetail(slug);
  const kindLabel = t ? TOPIC_KIND[t.kind].label : "算法";
  const description = t ? buildTopicDescZh(t.name, kindLabel, t.lede, t.sections.length, t.related.length) : "";
  const keywords = t ? buildTopicKeywordsZh(t.name, kindLabel, t.sections.map((s) => s.t)) : [];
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
          description,
          keywords: keywords.join(", "),
          about: kindLabel,
          teaches: t.sections.map((s) => s.t),
          programmingLanguage: SOLUTION_LANGUAGES,
          url: `${SITE_URL}/learn/${slug}/`,
          learningResourceType: "Tutorial",
          inLanguage: "zh-CN",
          isAccessibleForFree: true,
          provider: { "@type": "Organization", name: SITE_NAME, url: `${SITE_URL}/` },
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
