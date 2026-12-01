import HelpCenter from "@/components/pages/HelpCenterPage";
import { Metadata } from "next";
import { baseUrl } from "@/lib/baseUrl";

export const metadata: Metadata = {
  title: "Help Center",
  description:
    "Find answers and get support for Agaseke creators and supporters.",
  alternates: { canonical: "/help-center" },
  openGraph: {
    title: "Help Center | Agaseke",
    description:
      "Find answers and get support for Agaseke creators and supporters.",
    url: `${baseUrl}/help-center`,
    siteName: "Agaseke",
    images: [
      {
        url: "/agaseke.png",
        width: 1200,
        height: 630,
        alt: "Agaseke Help Center",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Help Center | Agaseke for Creators",
    description:
      "Find answers and get support for Agaseke for Creators creators and supporters.",
    images: ["/agaseke.png"],
  },
};

export default function page() {
  return <HelpCenter />;
}
