import ChangelogPage from "@/components/pages/ChangelogPage";
import { Metadata } from "next";
import { baseUrl } from "@/lib/baseUrl";

export const metadata: Metadata = {
  title: "Changelog",
  description:
    "Track Agaseke's progress. See current features and what's coming next.",
  alternates: { canonical: "/changelog" },
  openGraph: {
    title: "Changelog | Agaseke",
    description:
      "Track Agaseke's progress. See current features and what's coming next.",
    url: `${baseUrl}/changelog`,
    siteName: "Agaseke",
    images: [
      {
        url: "/agaseke.png",
        width: 1200,
        height: 630,
        alt: "Agaseke Changelog",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Changelog | Agaseke",
    description:
      "Track Agaseke's progress. See current features and what's coming next.",
    images: ["/agaseke.png"],
  },
};

export default function page() {
  return <ChangelogPage />;
}
