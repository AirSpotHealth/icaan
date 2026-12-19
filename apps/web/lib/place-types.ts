export const PLACE_TYPES = [
  { value: "healthcare", label: "Hospital & Healthcare" },
  { value: "education", label: "School & Education" },
  { value: "library", label: "Library & Civic" },
  { value: "office", label: "Office & Workplace" },
  { value: "food_drink", label: "Cafe & Restaurant" },
  { value: "retail", label: "Retail & Shopping" },
  { value: "transport", label: "Transit & Travel" },
  { value: "fitness", label: "Fitness & Sports" },
  { value: "entertainment", label: "Entertainment & Culture" },
  { value: "beauticians", label: "Salon & Personal Care" },
  { value: "other", label: "Other" },
] as const;

export type PlaceType = (typeof PLACE_TYPES)[number]["value"];

const validSet = new Set<string>(PLACE_TYPES.map((t) => t.value));

export function isPlaceType(value: string | null | undefined): value is PlaceType {
  return typeof value === "string" && validSet.has(value);
}

export function getPlaceTypeLabel(value: string | null | undefined): string {
  if (!value) return "";
  return PLACE_TYPES.find((t) => t.value === value)?.label ?? value;
}
