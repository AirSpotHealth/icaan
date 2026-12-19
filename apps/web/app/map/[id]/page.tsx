import { notFound } from "next/navigation";
import { MapShell } from "@/components/map-shell";
import { getPublicVenue } from "@/lib/services/public-venues";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const place = await getPublicVenue((await params).id);
  if (!place) notFound();
  return {
    title: `${place.name} on the map · ICAAN`,
    description: `Explore indoor air measurements at ${place.name}.`,
  };
}

export default async function LocationMap({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const place = await getPublicVenue((await params).id);
  if (!place) notFound();
  return <MapShell initialSelection={place} initialView="details" />;
}
