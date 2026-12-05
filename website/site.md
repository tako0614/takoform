---
title: About this site
description: Canonical Markdown sources, provenance, licensing, and archive notes for takoform.com.
---

# About this site

`takoform.com` publishes the Takoform v1 (`takoform.com/v1`) specification and
conformance documentation. This site operates no Host, payment service, or
central Form registry. Verify Form contracts with their Authors and inspect
capabilities through each Host's `/.well-known/takoform` endpoint.

## Sources

Every page under `/spec/v1/` is generated deterministically from `spec/v1/` in
the [Takoform repository](https://github.com/tako0614/takoform). The five
normative documents are currently unfrozen Editor's Drafts. Verbatim Markdown
sources are served under `/_source/v1/*.md`:

| Raw file | Authority |
| --- | --- |
| <a href="/_source/v1/README.md" target="_blank" rel="noopener"><code>/_source/v1/README.md</code></a> | Normative |
| <a href="/_source/v1/http.md" target="_blank" rel="noopener"><code>/_source/v1/http.md</code></a> | Normative |
| <a href="/_source/v1/authoring.md" target="_blank" rel="noopener"><code>/_source/v1/authoring.md</code></a> | Normative |
| <a href="/_source/v1/considerations.md" target="_blank" rel="noopener"><code>/_source/v1/considerations.md</code></a> | Normative (Sections 3 and 4.1) |
| <a href="/_source/v1/settlement.md" target="_blank" rel="noopener"><code>/_source/v1/settlement.md</code></a> | Optional (normative when enabled) |
| <a href="/_source/v1/examples.md" target="_blank" rel="noopener"><code>/_source/v1/examples.md</code></a> | Informative |

SHA-256 digests and draft or frozen status for the normative files are tracked
in `spec/v1.freeze.json` and verified by `bun run check:spec`.

## License

The specification, examples, and conformance tools in this repository are
licensed under the Apache License, Version 2.0, including its contributor
patent grant. See `LICENSE` in the repository for the full text.

## Pre-1.0 archive

Earlier pre-1.0 drafts remain in Git history on the `archive/pre-v1-forms-api`
branch. Current pages cover `takoform.com/v1` only.
