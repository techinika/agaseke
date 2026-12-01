export const revalidate = 300;

/* eslint-disable @typescript-eslint/no-explicit-any */
import { cache } from "react";
import { notFound } from "next/navigation";
import { adminDb } from "@/db/firebaseAdmin";
import { Metadata } from "next";
import { baseUrl } from "@/lib/baseUrl";
import ProductDetailPage from "@/components/pages/public/ProductDetailPage";
import ProductSchema from "@/components/seo/ProductSchema";
import { getProductPrice, getProductCurrency } from "@/lib/storePrices";
import { clampDescription, creatorOwnsDocument } from "@/lib/seo";

const getCreatorData = cache(async (username: string) => {
  try {
    const creatorSnap = await adminDb.collection("creators").doc(username).get();
    return creatorSnap.exists ? creatorSnap.data() : null;
  } catch {
    return null;
  }
});

const getProduct = cache(async (productId: string) => {
  try {
    const snap = await adminDb.collection("storeProducts").doc(productId).get();
    return snap.exists ? ({ id: snap.id, ...snap.data() } as Record<string, any>) : null;
  } catch {
    return null;
  }
});

function serialize<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ username: string; productId: string }>;
}): Promise<Metadata> {
  const { username, productId } = await params;
  const [creator, product] = await Promise.all([
    getCreatorData(username),
    getProduct(productId),
  ]);

  if (
    !creator ||
    !product ||
    product.active === false ||
    !creatorOwnsDocument(product, creator as Record<string, unknown>, username)
  ) {
    return { title: "Product Not Found", robots: { index: false, follow: false } };
  }

  const displayName = creator.name || username;
  const name = product.name || "Product";
  const image = product.imageUrl || `${baseUrl}/agaseke.png`;
  const description = clampDescription(
    product.description,
    `Buy ${name} from ${displayName} on Agaseke.`,
  );

  return {
    title: `${name} — ${displayName} Store`,
    description,
    alternates: { canonical: `/${username}/store/${productId}` },
    keywords: [name, displayName, username, "digital product", "store", "Agaseke"],
    openGraph: {
      title: `${name} | ${displayName} | Agaseke`,
      description,
      url: `${baseUrl}/${username}/store/${productId}`,
      siteName: "Agaseke",
      images: [{ url: image, width: 1200, height: 630, alt: name }],
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title: `${name} | ${displayName} | Agaseke`,
      description,
      images: [image],
    },
    robots: { index: true, follow: true },
  };
}

async function page({
  params,
}: {
  params: Promise<{ username: string; productId: string }>;
}) {
  const { username, productId } = await params;
  const [creator, product] = await Promise.all([
    getCreatorData(username),
    getProduct(productId),
  ]);

  if (
    !creator ||
    !product ||
    product.active === false ||
    !creatorOwnsDocument(product, creator as Record<string, unknown>, username)
  ) {
    notFound();
  }

  const displayName = creator.name || username;
  const name = product.name || "Product";
  const currency = getProductCurrency(product as any);
  const price = getProductPrice(product as any);
  const inStock = product.type !== "physical" || (product.stock ?? 0) > 0;
  const serializedCreator = serialize(creator);
  const serializedProduct = serialize(product);

  return (
    <>
      <ProductSchema
        name={name}
        description={clampDescription(
          product.description,
          `Buy ${name} from ${displayName} on Agaseke.`,
        )}
        price={price}
        currency={currency}
        image={product.imageUrl || `${baseUrl}/agaseke.png`}
        creatorName={displayName}
        creatorHandle={username}
        url={`/${username}/store/${productId}`}
        inStock={inStock}
      />
      <ProductDetailPage
        username={username}
        productId={productId}
        initialProduct={serializedProduct as any}
        initialCreator={serializedCreator}
      />
    </>
  );
}

export default page;
