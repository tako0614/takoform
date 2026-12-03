---
title: About this site
description: Scope, normative source mirrors, maturity status, licensing, and repository provenance for takoform.com.
---

# About this site

`takoform.com` publishes the Takoform v1 specification, implementation guides,
and conformance probe documentation. This site operates no Host and runs
neither a payment service nor a central Form registry. Verify Form contracts
with their Authors and inspect Host support through each Host's
`/.well-known/takoform` endpoint.

## Contents

| Section | Material |
| --- | --- |
| Specification (`/spec/v1/`) | Overview and Conventions, Core Protocol, Settlement Profile, Authoring Contracts, Considerations and References, and Examples. |
| Guides | Getting started, the v1 model, Client guide, Host guide, Authoring guide, Conformance probe guide, and Glossary. |
| Conformance | Documentation for the black-box HTTP probe, disposable reference Host, and Core and Settlement requirement coverage tool in the repository. |

## Normative sources and maturity

Every page under `/spec/v1/` is mirrored from `spec/v1/` in the
[Takoform repository](https://github.com/tako0614/takoform) and labeled as
normative or non-normative. Raw Markdown files are served at `/_source/v1/*.md`:

| Raw file | Authority and maturity |
| --- | --- |
| <a href="/_source/v1/README.md" target="_blank" rel="noopener"><code>/_source/v1/README.md</code></a> | Normative; Editor's Draft |
| <a href="/_source/v1/http.md" target="_blank" rel="noopener"><code>/_source/v1/http.md</code></a> | Normative; Editor's Draft |
| <a href="/_source/v1/settlement.md" target="_blank" rel="noopener"><code>/_source/v1/settlement.md</code></a> | Normative when enabled; Editor's Draft (live payment-rail validation pending before v1 freeze) |
| <a href="/_source/v1/authoring.md" target="_blank" rel="noopener"><code>/_source/v1/authoring.md</code></a> | Normative; Editor's Draft |
| <a href="/_source/v1/considerations.md" target="_blank" rel="noopener"><code>/_source/v1/considerations.md</code></a> | Sections 3 and 4.1 normative; Editor's Draft |
| <a href="/_source/v1/examples.md" target="_blank" rel="noopener"><code>/_source/v1/examples.md</code></a> | Informative |

The SHA-256 digests of the five normative files are recorded in
`spec/v1.freeze.json` and checked by `bun run check:spec`.

## License

The specification documents, guides, examples, and conformance tools in this
repository are licensed under the Apache License, Version 2.0, including its
contributor patent license. Read the full text in the repository's `LICENSE`
file.

## Pre-1.0 archive

Earlier pre-1.0 drafts and legacy packages remain in Git history on the
`archive/pre-v1-forms-api` branch. Current specifications and documentation
cover `takoform.com/v1` only.

## References

- [Takoform repository on GitHub](https://github.com/tako0614/takoform)
- [Specification (`/spec/v1/`)](/spec/v1/)
- [Conformance probe guide](/conformance/)
