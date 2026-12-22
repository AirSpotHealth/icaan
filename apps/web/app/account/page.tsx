import { authConfigured, accountStatus } from "@/lib/services/session";
import { redirect } from "next/navigation";
import { SiteHeader } from "@/components/site-header";
import { AccountForm } from "@/components/account-form";
import { DashboardShell } from "@/components/dashboard-shell";
export const metadata = { title: "Your account · ICAAN" };
import { cognitoSettings } from "@/lib/services/cognito";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string; pilot?: string }>;
}) {
  const params = await searchParams;
  const oauthError = params.error === "google";
  const forOrganization = params.next === "/organizations";
  let account;
  try {
    account = await accountStatus();
  } catch {
    redirect("/session-unavailable?returnTo=%2Faccount");
  }
  if (account && forOrganization) redirect("/organizations");
  const content = (
    <AccountForm
      forOrganization={forOrganization}
      configured={authConfigured()}
      cognito={params.pilot === "cognito" && !!cognitoSettings()}
      cognitoError={params.error === "cognito"}
      googleEnabled={
        authConfigured() && process.env.GOOGLE_AUTH_ENABLED === "true"
      }
      oauthError={oauthError}
      hasSession={account !== null}
      canReview={account?.canReview ?? false}
    />
  );
  return (
    <>
      {account === null && <SiteHeader />}
      {account !== null ? (
        <DashboardShell canReview={account.canReview}>
          <main className="workspace">{content}</main>
        </DashboardShell>
      ) : (
        <main className="workspace">{content}</main>
      )}
    </>
  );
}
