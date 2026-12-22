import { redirect } from "next/navigation";
import { cognitoSettings } from "@/lib/services/cognito";
import { SiteHeader } from "@/components/site-header";
import { PasswordRecovery } from "@/components/password-recovery";
import { recoveryConfigured } from "@/lib/services/recovery";
export const metadata = {
  title: "Reset your password · ICAAN",
  robots: { index: false, follow: false },
};
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  if (cognitoSettings()) redirect("/account");
  return (
    <>
      <SiteHeader />
      <main className="workspace">
        <PasswordRecovery
          mode="request"
          configured={recoveryConfigured()}
          expired={(await searchParams).error === "link"}
        />
      </main>
    </>
  );
}
