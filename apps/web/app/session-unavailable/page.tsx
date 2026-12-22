import { SiteHeader } from "@/components/site-header";
export const metadata = { title: "Account unavailable · ICAAN" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string }>;
}) {
  const requested = (await searchParams).returnTo;
  const destination =
    requested && ["/dashboard", "/account", "/my-readings", "/review", "/organizations"].includes(requested)
      ? requested
      : "/account";
  return (
    <>
      <SiteHeader />
      <main className="workspace">
        <section className="empty-state" role="alert">
          <h1>We couldn’t reconnect your account.</h1>
          <p>Please try again shortly. Your saved readings are still there.</p>
          <a className="button" href={destination}>
            Try again
          </a>
          <a className="text-button" href="/">
            Explore the map
          </a>
        </section>
      </main>
    </>
  );
}
