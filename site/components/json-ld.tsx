type JsonLdItem = Record<string, unknown>;

export function JsonLd({ data }: { data: JsonLdItem | JsonLdItem[] }) {
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
