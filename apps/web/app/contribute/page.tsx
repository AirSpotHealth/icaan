import { MapShell } from "@/components/map-shell";
import { selectedPlace } from "@/lib/contribution";
export const metadata = { title: "Add reading · ICAAN" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <MapShell initialSelection={selectedPlace(await searchParams)} />;
}
