# Account emails

These are the two HTML bodies used by iCAAN Auth. The title of each file is its subject. Keep the single provider-generated confirmation link intact. Recovery relies on a cookie in the browser that requested the reset. The reading form keeps its draft in the original tab.

Preview both messages with a disposable URL substituted for the template variable. Check the link, narrow screens and the same-browser recovery flow. In the intended Supabase project, update only the matching confirmation and recovery subjects and bodies under Authentication → Emails. Do not push the local project configuration over a hosted instance. Keep credentials in the provider settings.

## Inbox logo

The [square wordmark](../../apps/web/public/brand/icaan.svg) and [PNG preview](../../apps/web/public/brand/icaan.png) are separate from the message body. Gmail controls the sender avatar. On 19 December 2026 the domain published a DMARC reject policy. There was no default BIMI record or mark certificate. Before enabling BIMI, obtain a certificate for the approved artwork, verify the certificate and logo are served over HTTPS, and follow the issuer’s DNS instructions. Confirm the result in an independent inbox. No DNS or certificate changes were made for these files.
