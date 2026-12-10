import "@/styles/globals.css";

import type { Metadata, Viewport } from "next";
import { RootShell } from "@/components/root-shell";
import {
  OG_IMAGE_EN_URL,
  SITE_EN_DESCRIPTION,
  SITE_EN_TITLE,
  SITE_NAME,
  SITE_URL,
} from "@/lib/seo-data";
import { SITE_KEYWORDS_EN } from "@/lib/seo-meta";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  title: {
    default: SITE_EN_TITLE,
    template: "%s · CodingDance",
  },
  description: SITE_EN_DESCRIPTION,
  keywords: SITE_KEYWORDS_EN,
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-snippet": -1,
      "max-image-preview": "large",
      "max-video-preview": -1,
    },
  },
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    locale: "en_US",
    alternateLocale: ["zh_CN"],
    title: SITE_EN_TITLE,
    description: SITE_EN_DESCRIPTION,
    images: [{ url: OG_IMAGE_EN_URL, width: 1200, height: 630, alt: SITE_EN_TITLE }],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_EN_TITLE,
    description: SITE_EN_DESCRIPTION,
    images: [OG_IMAGE_EN_URL],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0e14" },
  ],
};

export default function EnLayout({ children }: { children: React.ReactNode }) {
  return <RootShell locale="en">{children}</RootShell>;
}
