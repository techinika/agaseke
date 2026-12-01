import JsonLd from "@/components/seo/JsonLd";
import { getProductSchema, getBreadcrumbSchema } from "@/lib/schemas";

interface ProductSchemaProps {
  name: string;
  description: string;
  price: number;
  currency: string;
  image: string;
  creatorName: string;
  creatorHandle: string;
  url: string;
  inStock?: boolean;
}

export default function ProductSchema({
  name,
  description,
  price,
  currency,
  image,
  creatorName,
  creatorHandle,
  url,
  inStock = true,
}: ProductSchemaProps) {
  const product = getProductSchema(
    name,
    description,
    price,
    currency,
    image,
    creatorName,
    url,
    inStock,
  );

  const breadcrumbs = getBreadcrumbSchema([
    { name: "Home", url: "/" },
    { name: creatorName, url: `/${creatorHandle}` },
    { name: "Store", url: `/${creatorHandle}?tab=store` },
    { name, url },
  ]);

  return (
    <>
      <JsonLd data={product} />
      <JsonLd data={breadcrumbs} />
    </>
  );
}