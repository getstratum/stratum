# The organization's brand (Marca)

An organization's colors, logos and a few messages of its own, in the
console and in the apps that show the brand: the chat portal and Stratum
Enterprise ([ADR-0031](../adr/0031-organization-brand.md); migration 072,
`lib/brand.js`, `lib/brand-store.js`). A brand adds to Stratum's look and
texts; it never removes "con Stratum", the reason a message was blocked or
the notice that conversations can be audited.

| | |
|---|---|
| Who edits it | Owners (`brand.manage`), in **Marca**. Admins, Team managers and Auditors see it (`brand.read`). |
| Plan | The plan's function `branding` ([ADR-0020](../adr/0020-organizations-and-the-operator.md), `organizations.features`). An organization without functions listed has every one, so a self-hosted console can always brand itself. Without it, **Marca** is hidden and the console, the portal and Stratum Enterprise keep Stratum's look. |
| Colors | A primary and an optional secondary, `#rrggbb`. |
| Images | Logo for light backgrounds, logo for dark ones (optional: else the light one), a square icon (the favicon), an image for the portal's sign-in page. PNG, WebP or JPEG; up to 512 KB each, 1.5 MB the sign-in image, 4096 px a side. The type is checked by its bytes, not its name. No SVG. A PNG logo loses its transparent margins when it is uploaded (`lib/png.js`): wherever a logo shows, its height is bounded, and margins made it small. Best wide, about 600 × 150 px. |
| Messages | A closed list, in Spanish and English, plain text up to 280 characters (no `<` or `>`): the portal's welcome (`{name}` is the person's first name) and the line under it, the sign-in page's footer, who to ask for help, and a line added when a message is blocked, when the evaluator does not answer and when the person has no access. A missing language falls back to Stratum's text. |
| Audit | Each draft saved, image added, publication, return to an earlier version and stop: `brand.draft`, `brand.asset`, `brand.publish`, `brand.unpublish`. |

## Colors that stay legible

From the primary the console works out, for each theme, the tokens of
`app/tokens.css` that carry the brand: the fill (`accent`), its hover, its
light tint, the color for text and focus (`accent-text`), the text on the
fill (`on-accent`) and the side bar's active item. Every pair that carries
text is checked against WCAG AA (4.5:1); one that fails moves its
lightness, keeping the hue, until it passes. **Marca** shows, for each
token and theme, the color asked for, the one used and their contrast, and
a preview of both themes before publishing.

The secondary colors what marks without carrying text (a chart's second
series, project marks in the portal). Semantic colors (ok, warning, error)
never change.

## Drafts and versions

1. **Guardar borrador** keeps what is in **Marca** without showing it to
   anyone.
2. **Publicar** makes it the version in use, with a note. Each publication
   is a new number and stays.
3. **Volver a esta** publishes an earlier version again, as a new number.
4. **Quitar la marca** goes back to Stratum's look; the versions
   stay.

The console applies a publication on its next page, the apps within a
minute.

## For apps: the API v1

Apps read the brand with a service token (or an OAuth client) with the
scope `brand.read`:

```sh
curl -H "Authorization: Bearer $TOKEN" https://console.example.com/api/v1/brand
```

```json
{ "brand": {
    "version": 3,
    "published_at": "2026-12-16T14:02:11.120Z",
    "primary": "#0057b8", "secondary": null,
    "tokens": { "light": { "accent": "#0057b8", "on-accent": "#ffffff", "...": "..." },
                "dark":  { "accent": "#1d85ff", "...": "..." } },
    "assets": { "logo_light": { "sha256": "9f2c…", "mime": "image/png", "width": 480, "height": 120 } },
    "messages": { "es": { "help": "Mesa de ayuda: interno 4000" } } } }
```

`brand` is `null` without a brand in use, or when the plan does not
include one. `tokens.light` and `tokens.dark` are the values of the CSS
custom properties `--st-<name>` in each theme (`null`: Stratum's own).
Ask again every minute or so with `If-None-Match`: the answer is 304
while the brand is the same.

`GET /api/v1/brand/assets/{sha256}` gives an image, its bytes in base64.
It is named by its hash and never changes: keep it, and serve it from the
app's own origin, so a sign-in page shows the brand while the console is
down.
