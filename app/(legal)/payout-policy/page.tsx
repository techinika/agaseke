import PayoutPolicy from "@/components/pages/Legal/PayoutPolicyPage";
import { Metadata } from "next";
import { baseUrl } from "@/lib/baseUrl";

export const metadata: Metadata = {
  title: "Payout Policy",
  description:
    "Learn how and when creators receive their funds on Agaseke.",
  alternates: { canonical: "/payout-policy" },
  openGraph: {
    title: "Payout Policy | Agaseke",
    description:
      "Learn how and when creators receive their funds on Agaseke.",
    url: `${baseUrl}/payout-policy`,
    siteName: "Agaseke",
    images: [
      {
        url: "/agaseke.png",
        width: 1200,
        height: 630,
        alt: "Agaseke Payout Policy",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Payout Policy | Agaseke",
    description: "Learn how and when creators receive their funds on Agaseke.",
    images: ["/agaseke.png"],
  },
};

export default function page() {
  return <PayoutPolicy />;
}
