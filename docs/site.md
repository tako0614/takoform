# Site development and publication

The documentation site at `takoform.com` is built with VitePress from
`website/` and mirrors the canonical specification under `spec/v1/`.

## Local workflow

```console
bun install --frozen-lockfile
bun run site:write
bun run check
bun run site:preview
```

- Edit canonical specification text only under `spec/v1/` (updating
  `spec/v1.freeze.json` only on an intentional reviewed spec revision).
- Run `bun run site:write` to regenerate `website/spec/v1/*.md` and
  `website/public/_source/v1/*.md`. Do not hand-edit generated mirrors.
- `bun run check` verifies freeze digests, vendor neutrality, Markdown links
  and anchors, the black-box conformance suite, the deploy contract, mirror
  parity, and deterministic VitePress build output.

## Deployment contract

Site publication follows [`scripts/deploy.mjs`](../scripts/deploy.mjs). Inspect
its machine-readable contract with:

```console
bun run deploy -- --contract
```

`bun run check` and `bun run build:site` are read-only and never publish to
production.
