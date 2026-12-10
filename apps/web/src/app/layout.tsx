import type { Metadata } from "next";
import { Inter, Newsreader } from "next/font/google";
import { ConsentBanner } from "@/components/consent-banner";
import { DevServiceWorkerCleanup } from "@/components/dev-service-worker-cleanup";
import { MotionProvider } from "@/components/motion/motion-provider";
import { PostHogAuthSync } from "@/components/posthog-auth-sync";
import { TextareaAutoGrow } from "@/components/textarea-auto-grow";
import { ThemeProvider } from "@/components/theme-provider";
import { cardFontInitScript } from "@/lib/ui/card-font-config";
import { themeInitScript } from "@/lib/ui/theme-init";
import { SITE_URL } from "@/lib/site/url";
import "./globals.css";
import "@/components/ui/overlays.css";

// Both typefaces are downloaded when the app is built and served from this
// site with the page, preloaded. They used to come from Google's servers
// through a stylesheet the first paint had to wait for: two more servers to
// look up and connect to on every cold visit. globals.css reads the variables.
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });
const newsreader = Newsreader({
  subsets: ["latin"],
  style: ["normal", "italic"],
  axes: ["opsz"],
  display: "swap",
  variable: "--font-newsreader",
});

export const metadata: Metadata = {
  // Resolves relative OG image and canonical URLs to absolute ones, which
  // link previews (iMessage, Slack, X) require.
  metadataBase: new URL(SITE_URL),
  title: "Dekki — Learn More, Study Less",
  description:
    "Create and study flashcards in less time using AI-Powered Spaced Repetition that adapts to your learning.",
  icons: {
    icon: [
      { url: "/favicon.png", type: "image/png" },
      { url: "/brand/dekki-mark.svg", type: "image/svg+xml" },
    ],
    apple: "/icon-192.png",
  },
  openGraph: {
    title: "Dekki — Learn More, Study Less",
    description:
      "Create and study flashcards in less time using AI-Powered Spaced Repetition that adapts to your learning.",
    siteName: "Dekki",
    images: [{ url: "/brand/dekki-banner.png", width: 1200, height: 630 }],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Dekki — Learn More, Study Less",
    description:
      "Create and study flashcards in less time using AI-Powered Spaced Repetition that adapts to your learning.",
    images: ["/brand/dekki-banner.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${newsreader.variable}`} suppressHydrationWarning>
      <head>
        {/* The icon font, from this site (copied there by next.config.ts). */}
        <link
          rel="preload"
          href={`${process.env.NEXT_PUBLIC_REMIXICON_ASSETS}/remixicon.woff2`}
          as="font"
          type="font/woff2"
          crossOrigin=""
        />
        <link href={`${process.env.NEXT_PUBLIC_REMIXICON_ASSETS}/remixicon.css`} rel="stylesheet" />
        {/*
          Nothing in <head> may wait on a client chunk. These scripts once came
          from "use client" modules (so the layout got client references, not
          strings) and went through next/script (a client component). When
          those chunks arrived after hydration started, React suspended inside
          <head>, resumed with its hydration cursor still there, failed to
          match the app shell in <body> (#418) and re-rendered the whole page.
          Plain inline scripts from server-safe modules also run while the
          HTML is parsed, before any bundle loads.
        */}
        <script id="deephaus-theme-init" dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <script id="deephaus-card-font-init" dangerouslySetInnerHTML={{ __html: cardFontInitScript }} />
      </head>
      <body>
        <DevServiceWorkerCleanup />
        <PostHogAuthSync />
        <TextareaAutoGrow />
        <ThemeProvider>
          <MotionProvider>{children}</MotionProvider>
          <ConsentBanner />
        </ThemeProvider>
      </body>
    </html>
  );
}
