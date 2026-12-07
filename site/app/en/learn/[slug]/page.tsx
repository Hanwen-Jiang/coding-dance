import type { Metadata } from "next";
import { JsonLd } from "@/components/json-ld";
import { TopicView } from "@/components/topic-view";
import { topicKindInfo } from "@/lib/i18n-shared";
import {
  getSeoTopicEn,
  languageAlternates,
  OG_IMAGE_EN_URL,
  SITE_NAME,
  SITE_URL,
} from "@/lib/seo-data";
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
  const t = getSeoTopicEn(slug);
  const title = t
    ? `${t.name} - Data Structures & Algorithms Visualization`
    : `${slug} - Data Structures & Algorithms`;
  const kind = t ? topicKindInfo(t.kind, "en").label : "Algorithm";
  const desc = t
    ? `${t.name} (${kind}): ${t.lede} Interactive visual walkthrough (${t.sections.length} sections) and ${t.related.length} related problems.`
    : `Interactive algorithm visualization and core templates for ${slug}.`;
  return {
    title,
    description: desc.slice(0, 165),
    alternates: {
      canonical: `/en/learn/${slug}/`,
      languages: languageAlternates(`/learn/${slug}/`),
    },
    openGraph: {
      url: `/en/learn/${slug}/`,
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

export default async function EnTopicPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const t = getSeoTopicEn(slug);
  const name = t ? t.name : slug;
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
      description: t?.lede ?? name,
      url: `${SITE_URL}/en/learn/${slug}/`,
      inLanguage: "en",
      educationalLevel: "Intermediate",
      learningResourceType: "Interactive Visualization",
    },
  ];
  return (
    <>
      <JsonLd data={ld} />
      <TopicView key={slug} slug={slug} seoFallback={t ?? undefined} />
    </>
  );
}
