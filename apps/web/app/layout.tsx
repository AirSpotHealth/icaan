import type { Metadata } from "next";
import "./globals.css";
import "./explorer.css";
export const metadata: Metadata = {
  title: "ICAAN · Air quality map",
  description:
    "Explore indoor air measurements, discover places and follow air quality over time.",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
