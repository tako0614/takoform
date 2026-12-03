# Takoform documentation design

Approved direction: a clear, single-version documentation site for
`takoform.com/v1` serving Form/Interface/Meter authors, Host implementers, and
Client implementers.

## Shared system

- Genre: modern-minimal, technical, and restrained.
- Home: introduce the Form/Interface/Meter/Host/Client model and optional
  Settlement Profile, show one concrete request/response lifecycle, then link
  role-specific guides and the normative specification.
- Documentation: long-document layout with a single clean sidebar and outline
  (no multi-version switcher or legacy catalog noise).
- Preserve VitePress's installed sans/mono fonts, light/dark palette, local
  search, footer, and keyboard conventions (`--vp-c-*`, `--vp-font-family-base`,
  `--vp-font-family-mono`). No external fonts, imagery, decorative motion, or
  fabricated metrics.
- Home spacing uses named local tokens in `website/.vitepress/theme/home.css`.
  Controls maintain a minimum 44px touch target and visible focus ring.

## Information architecture

The site is English-only and documents `takoform.com/v1`:

- `/` — Overview (`HomePage`)
- `/spec/v1/` — Mirrored normative specification (`Overview and Conventions`,
  `Core Protocol`, `Settlement Profile`, `Authoring Contracts`, and
  `Considerations and References`) plus informative `Examples`, with raw
  Markdown sources served verbatim at `/_source/v1/*.md`.
- `/start/`, `/model/`, `/client/`, `/host/`, `/authoring/`, `/conformance/`,
  `/glossary`, `/site` — Concise implementation and reader guides.

Generated mirrors under `website/spec/v1/` and raw copies under
`website/public/_source/v1/` are derived deterministically by `scripts/site.mjs`
and never hand-edited.
