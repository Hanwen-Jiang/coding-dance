import type { Metadata } from "next";

import { JsonLd } from "@/components/json-ld";
import { TopicList } from "@/components/topic-list";
import { getSeoTopics, languageAlternates, OG_IMAGE_URL, SITE_NAME, SITE_URL } from "@/lib/seo-data";

const LEARN_TITLE = "数据结构与算法基础";
const LEARN_DESC =
  "CodingDance 数据结构与算法基础专题：覆盖数组前缀和、哈希表、链表、二叉树、图论、回溯、动态规划等 22 个核心专题，配逐步高亮动画、六语言代码模板与关联热题。";

export const metadata: Metadata = {
  title: LEARN_TITLE,
  description: LEARN_DESC,
  alternates: {
    canonical: "/learn/",
    languages: languageAlternates("/learn/"),
  },
  openGraph: {
    url: "/learn/",
    title: `${LEARN_TITLE} · ${SITE_NAME}`,
    description: LEARN_DESC,
    images: [{ url: OG_IMAGE_URL, width: 1200, height: 630, alt: `${LEARN_TITLE} · ${SITE_NAME}` }],
  },
  twitter: {
    card: "summary_large_image",
    title: `${LEARN_TITLE} · ${SITE_NAME}`,
    description: LEARN_DESC,
    images: [OG_IMAGE_URL],
  },
};

export default function LearnPage() {
  const topics = getSeoTopics();
  const schemas = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: SITE_NAME, item: `${SITE_URL}/` },
        { "@type": "ListItem", position: 2, name: LEARN_TITLE, item: `${SITE_URL}/learn/` },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: LEARN_TITLE,
      description: LEARN_DESC,
      url: `${SITE_URL}/learn/`,
      inLanguage: "zh-CN",
    },
  ];
  return (
    <>
      <JsonLd data={schemas} />
      <TopicList initialData={{ topics }} />
    </>
  );
}
