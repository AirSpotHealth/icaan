"use client";
import { locationMapURL } from "@/lib/location-link";
import { ShareLink } from "./share-link";

export function ShareLocation({ id, name }: { id: string; name: string }) {
  return (
    <ShareLink
      path={locationMapURL(id)}
      title={`${name} · ICAAN`}
      subject="location"
    />
  );
}
