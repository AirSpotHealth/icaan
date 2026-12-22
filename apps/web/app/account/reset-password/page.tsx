import { redirect } from "next/navigation";
import { cognitoSettings } from "@/lib/services/cognito";
import { SiteHeader } from "@/components/site-header";
import { PasswordRecovery } from "@/components/password-recovery";
import { hasRecovery } from "@/lib/services/recovery";
export const metadata = {
  title: "Choose a new password · ICAAN",
  robots: { index: false, follow: false },
};
export default async function Page() {
  if (cognitoSettings()) redirect("/account");
  if (!(await hasRecovery())) redirect("/account/forgot-password?error=link");
  return (
    <>
      <SiteHeader />
      <main className="workspace">
        <PasswordRecovery mode="reset" configured />
      </main>
    </>
  );
}
