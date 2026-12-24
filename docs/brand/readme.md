# Scena brandbook

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/scena-lockup-dark.svg">
  <img src="assets/scena-lockup-light.svg" width="320" alt="Scena signature">
</picture>

Write **Scena** in prose and `scena` in commands. The signature pairs the ribbon symbol with lowercase lettering drawn from Recoleta Bold. Use the [supplied artwork](#artwork) to preserve the curves and spacing. Scale it uniformly.

## Color and placement

Use these color pairs for the signature and avatars. For the app, follow the [Scena Margin color roles](../../DESIGN.md#colors). The ribbon can sit on Cream while the canvas uses paper.

| Light | Dark |
| --- | --- |
| <img src="assets/scena-avatar-light.svg" alt="Espresso ribbon on Cream" width="96"> | <img src="assets/scena-avatar-dark.svg" alt="Cream ribbon on Roast" width="96"> |
| Espresso `#593628` on Cream `#F7EFE2` | Cream `#F7EFE2` on Roast `#211711` |

The folds fade into the background. On a photo or pattern, put the signature on a solid Cream or Roast field. Leave a quarter of the symbol height clear on all sides. The square avatars already include this space.

For a cover, start with a signature 160 CSS px wide on screen or 35 mm wide in print. Check a proof at the final size. The [site header](../../site/src/layouts/Marketing.astro) uses a smaller signature to fit the navigation.

Use the symbol alone when the name appears nearby. Start at 24 px for the gradient symbol or 16 px for the one-ink version. Use one ink when the output cannot reproduce the folds.

## Cover typography

Use [Instrument Sans](../../site/public/assets/instrument-sans.woff2) for covers and title cards. Reserve Recoleta for the wordmark. See [DESIGN.md](../../DESIGN.md) for interface and site typography.

| Role | Weight | Size / line height |
| --- | --- | --- |
| Large title | Semibold | 48 / 52 px |
| Compact title | Semibold | 32 / 36 px |
| Body | Regular | 16 / 24 px |
| Label | Medium or Semibold | 14 / 20 px |

## Artwork

Prefer SVG. Use PNG when the destination needs a raster image. The signatures and symbols have transparent backgrounds.

| Artwork | Light | Dark | One ink |
| --- | --- | --- | --- |
| Signature | [SVG](assets/scena-lockup-light.svg) · [PNG](assets/scena-lockup-light.png) | [SVG](assets/scena-lockup-dark.svg) · [PNG](assets/scena-lockup-dark.png) | [SVG](assets/scena-lockup-mono.svg) |
| Symbol | [SVG](assets/scena-symbol-light.svg) | [SVG](assets/scena-symbol-dark.svg) | [SVG](assets/scena-symbol-mono.svg) |
| Avatar | [SVG](assets/scena-avatar-light.svg) · [PNG](assets/scena-avatar-light.png) | [SVG](assets/scena-avatar-dark.svg) · [PNG](assets/scena-avatar-dark.png) | |

The [approved reference](assets/scena-reference.svg) shows the original signature on Cream.

<img src="assets/scena-reference.svg" width="420" alt="Original Scena signature centered on a Cream artboard">
