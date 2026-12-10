import type { Metadata } from "next";

import { JsonLd } from "@/components/json-ld";
import { TopicView } from "@/components/topic-view";
import { topicKindInfo } from "@/lib/i18n-shared";
import { getSeoTopicDetailEn, languageAlternates, OG_IMAGE_EN_URL, SITE_NAME, SITE_URL } from "@/lib/seo-data";
import {
  buildTopicDescEn,
  buildTopicKeywordsEn,
  SOLUTION_LANGUAGES,
  topicFullTitleEn,
  topicTitleEn,
} from "@/lib/seo-meta";
import { TOPIC_SLUGS } from "@/lib/topic-slugs";

export const dynamicParams = false;

export function generateStaticParams() {
  return TOPIC_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const t = getSeoTopicDetailEn(slug);
  if (!t) {
    return {
      title: `${slug} – Visual Guide`,
      alternates: { canonical: `/en/learn/${slug}/`, languages: languageAlternates(`/learn/${slug}/`) },
    };
  }
  const kind = topicKindInfo(t.kind, "en").label;
  const title = topicTitleEn(t.name);
  const fullTitle = topicFullTitleEn(t.name);
  const desc = buildTopicDescEn(t.name, kind, t.lede, t.sections.length, t.related.length);
  const keywords = buildTopicKeywordsEn(
    t.name,
    kind,
    t.sections.map((s) => s.t),
  );
  return {
    title,
    description: desc,
    keywords,
    alternates: {
      canonical: `/en/learn/${slug}/`,
      languages: languageAlternates(`/learn/${slug}/`),
    },
    openGraph: {
      url: `/en/learn/${slug}/`,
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

export default async function EnTopicPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const t = getSeoTopicDetailEn(slug);
  const name = t ? t.name : slug;
  const kind = t ? topicKindInfo(t.kind, "en").label : "Algorithm";
  const desc = t ? buildTopicDescEn(t.name, kind, t.lede, t.sections.length, t.related.length) : name;
  const keywords = t ? buildTopicKeywordsEn(t.name, kind, t.sections.map((s) => s.t)) : [];
  const ld = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Problems", item: `${SITE_URL}/en/` },
        { "@type": "ListItem", position: 2, name: "Foundations", item: `${SITE_URL}/en/learn/` },
        { "@type": "ListItem", position: 3, name, item: `${SITE_URL}/en/learn/${slug}/` },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "LearningResource",
      name,
      description: desc,
      keywords: keywords.join(", "),
      about: kind,
      teaches: t?.sections.map((s) => s.t) ?? [],
      programmingLanguage: SOLUTION_LANGUAGES,
      url: `${SITE_URL}/en/learn/${slug}/`,
      inLanguage: "en",
      educationalLevel: "Intermediate",
      learningResourceType: "Interactive Visualization",
      isAccessibleForFree: true,
      provider: { "@type": "Organization", name: SITE_NAME, url: `${SITE_URL}/` },
    },
  ];
  return (
    <>
      <JsonLd data={ld} />
      <TopicView key={slug} slug={slug} seoFallback={t ?? undefined} />
    </>
  );
}
