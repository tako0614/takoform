# Takoform documentation design

Approved direction: a calm W3C Technical Report / IETF RFC style specification
site for `takoform.com/v1` serving protocol implementers, contract authors, and
operators.

## Visual system

- Genre: technical specification (editorial restraint, zero marketing chrome).
- Palette: locked named custom properties (`--tf-*`) in
  `website/.vitepress/theme/custom.css` overriding VitePress defaults completely
  (no default indigo/purple accents or decorative shadows):
  - Light mode: `#ffffff` paper, `#f7f8fa` subtle surface, `#f6f8fa` code
    background, `#111827` primary ink, `#4b5563` secondary ink, `#d0d7de`
    hairline rules, `#005a9c` standards-body cobalt accent (`#004478` hover),
    `#2e7d32` / `#f5fbf6` W3C Example accent, and `#475569` / `#f8fafc` W3C Note
    accent.
  - Dark mode: `#111418` paper, `#181c22` surface, `#161a20` code background,
    `#e6edf3` primary ink, `#9aa4b2` secondary ink, `#2d333b` hairline rules,
    and `#6cb4ee` accent (`#93c9f5` hover).
- Typography: preserve VitePress's installed local sans and monospace font
  stacks (`--vp-font-family-base`, `--vp-font-family-mono`). Headings are always
  upright roman (`font-style: normal`) with tabular numerals; `h1` and `h2` use
  the standards-body cobalt accent with a hairline bottom rule under `h2`.
  Reading measure stays near 68-72ch. Tables use crisp hairline borders without
  alternating zebra tint; blockquotes use square-corner W3C Note styling.
- Chrome and responsiveness: flat hairline navigation bar (`Specification`,
  `Parts`, `Conformance`), left sidebar TOC (`Specification` and `Project`),
  and right page outline. Root `overflow-x: clip`, minimum 44px touch targets on
  primary interactive links/controls, visible `:focus-visible` outlines,
  `code-wrap.mjs` hanging-indent line wrapping, and `breakTableCode` table code
  wrapping across 320 / 375 / 414 / 768 px viewports. No external fonts,
  illustrations, fake window chrome, decorative motion, or invented metrics.

## Information architecture

The site is English-only and documents `takoform.com/v1`:

- `/` (Technical Report cover in `HomePage.vue`): title, draft subtitle, short
  abstract, 3-row metadata `<dl>`, `Specification` table (single-page edition
  plus all six parts with `target="_blank"` raw Markdown links), one short
  `POST /v1/resources` request/response example, and a compact colophon linking
  to `/conformance/` and `/site`.
- `/spec/v1/all`: single-page complete specification concatenating all six
  parts (`README.md`, `http.md`, `authoring.md`, `considerations.md`,
  `settlement.md`, `examples.md`) with prefix-disambiguated headings and in-page
  links for continuous reading and `Ctrl+F` search.
- `/spec/v1/`: multi-part mirrored specification (`Overview and Conventions`,
  `Core Protocol`, `Authoring Contracts`, `Considerations and References`,
  `Settlement Profile`, and informative `Examples`), each opening directly with
  its document heading and status line. Verbatim raw Markdown sources are served
  at `/_source/v1/*.md` (linked from `/` and `/site`) and always use
  `target="_blank" rel="noopener"` to bypass VitePress's client-side SPA router
  (enforced by `checkDistLinks()`).
- `/conformance/`: concise guide to the black-box HTTP probe, disposable
  reference Host, and coverage script in `conformance/v1/`.
- `/site`: short colophon with canonical raw Markdown links, licensing, and
  pre-1.0 archive notes.

Retired guide routes (`/start/`, `/model/`, `/client/`, `/host/`,
`/authoring/`, `/glossary`, and their `/en/` aliases) 301-redirect in
`website/public/_redirects` to the corresponding `/spec/v1/*` sections.

Generated mirrors under `website/spec/v1/` (including `website/spec/v1/all.md`)
and raw copies under `website/public/_source/v1/` are derived deterministically
by `scripts/site.mjs` and never hand-edited.
