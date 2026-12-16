# ADR-0031: An organization's brand: colors, logos and a few messages

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

The people of an organization meet Stratum in its portal (sign-in and
chat), in the reports and notices it sends, and in Stratum Enterprise and
the console. Customers ask for those to look like their own tools: their
colors, their logo, and some texts in their words (the welcome, who to ask
for help).

What makes it possible already: every color of the console, the portal,
Stratum Enterprise and Administración is a custom property (`--st-*`,
`app/tokens.css`), in a light and a dark theme, and pages never write a raw
color (`test/tokens.test.mjs`). A brand changes those properties and
nothing else.

What has to hold:

- **Legible.** A customer's color that does not reach WCAG AA on the
  surfaces it lands on must not make the product unreadable, in either
  theme.
- **Honest.** A brand changes how a message reads, never what it says: a
  person is still told that a message was blocked and why, that their
  conversations can be audited, and that Stratum runs the service.
- **Safe.** Images come from Owners, but are served to everyone in the
  organization, and before sign-in: nothing that runs.
- **Traceable.** Who changed the brand and when, and what it was before.

## Decision

1. **The console holds the brand.** One per organization, in **Marca**
   (Owners only, a new permission `brand.manage`; Admins and Auditors read
   it). The portal, Stratum Enterprise and the console itself apply it.
   Administración de Stratum (the operator's) never does.

2. **Versions.** Every save is a draft; **Publicar** makes it the version
   in use; each published version stays, and an earlier one can be
   published again. Drafts, publications and returns go to the Audit log
   with who. Tables `org_brand_versions` and `org_brand_assets` (migration
   072).

3. **Colors: one primary, an optional secondary, the rest derived.**
   - From the primary the console derives, for each theme, what the
     tokens need: the fill (`accent`), its hover, its light tint, the
     color for text and focus (`accent-text`) and the text on the fill
     (`on-accent`), plus the side bar's active item.
   - Every pair that carries text is checked against 4.5:1 (the same pairs
     `test/tokens.test.mjs` checks). One that fails is not saved as it is:
     the console moves its lightness, keeping the hue, until it passes, and
     shows both, the color asked for and the one used. A primary that
     cannot be made to pass in some role (rare) is used as a fill only.
   - The secondary, if any, colors what marks without carrying text
     (project marks in the portal, a chart's second series).
   - Semantic colors (ok, warning, error) never change with a brand.

4. **Logos and images.** A logo for the light theme, one for the dark one
   (optional: else the light one), a square icon (favicon), and an image
   for the portal's sign-in page (optional). PNG, WebP or JPEG; up to
   512 KB each, 1.5 MB the sign-in image; the console checks the type by
   its bytes, not its name, and stores them in its database
   (`org_brand_assets`, by their SHA-256). **No SVG** to start: an SVG can
   carry scripts and external references, and serving it before sign-in
   needs a sanitizer we would own. It can come later on its own.

5. **Messages: a closed list, in Spanish and English**, plain text, up to
   280 characters, with only the placeholders each one allows:
   - the portal's welcome (title and line under it) and the sign-in page's
     footer;
   - who to ask for help (a name, an address or a link);
   - a line added to what the portal says when a message is blocked, when
     the evaluator does not answer and when the person has no access.

   They are added to Stratum's text, never instead of it: the reason a
   message was blocked, its category, and the notice that conversations
   can be audited are always there. A missing language falls back to
   Stratum's own text.

6. **"con Stratum" stays**, small, in the portal's sign-in page and under
   the chat. Not part of the brand.

7. **How apps get it.** `GET /api/v1/brand` with the app's service token
   (a new scope `brand.read`; tokens work only through the API v1): the
   version in use, its derived tokens for both themes as `#rrggbb`, the
   messages and the assets' hashes; `GET /api/v1/brand/assets/{sha256}`
   gives each image, its bytes in base64 (the console's own pages take the
   bytes from `/api/brand/assets/<sha>`). Apps keep the last version they got (memory and, the
   portal, its own disk), ask again every minute with its ETag, and serve
   the images from their own origin, so the sign-in page never calls the
   console and keeps working while the console is down. Without a brand, or
   with the console never reached, Stratum's look.

8. **Where it applies.**
   - **Portal:** sign-in, chat, dialogs, favicon, the PDF of reports.
   - **Stratum Enterprise:** its pages and the emails of Avisos.
   - **Console:** its pages after sign-in, and later its emails
     (invitations, alerts). Its sign-in page stays Stratum's: in an
     installation with several organizations, nobody is known there yet.

   Each app turns the derived tokens into a `<style>` after `tokens.css`,
   rendered by the server, so the first paint is already the brand's.

9. **Who has it.** A plan function, `branding` (ADR-0020): the console
   shows Marca when the organization's features are null (not managed:
   the installation decides) or include it. In Stratum Enterprise, the
   portal and the app also need `branding` in the installation's license.
   The console is open source: a self-hosted console can brand itself; what
   the license and the plan gate is the portal, Stratum Enterprise and
   their emails and PDFs, where the customer's people see it.

## Consequences

- An organization changes its look without touching code or deployments,
  and with a preview and a way back.
- Contrast is the console's job, not the customer's: a brand never makes
  the product unreadable, at the cost of showing a color slightly off the
  one asked for, and saying so.
- Images live in the console's database: small by design, backed up with
  it, and a stolen image URL leads to nothing private.
- One more call from each app to the console, off the request path and
  cached.

## Stages

1. **OSS:** migration 072, the API, the derivation and its tests, Marca
   with a live preview in both themes, the console applying it (colors,
   side bar logo, favicon), `brand.read` for service tokens.
2. **Enterprise:** the portal and Stratum Enterprise applying it (pages,
   PDF, emails), the license function `branding`, the messages; the
   console's emails.

## ISO/IEC 42001

A.8.2 (information for users): what people are told about the system
(blocked messages, auditing, who runs it) cannot be removed by a brand.
