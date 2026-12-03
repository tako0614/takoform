# AGENTS.md

> このファイルは `takos-control/engineering.policy.json` と `ecosystem.repos.json` から generator v1 で生成されています。手編集しないでください。

## Repository

- Scope: Vendor-neutral Takoform v1 (takoform.com/v1) HTTP protocol specification, optional Draft Settlement Profile, clean-room black-box conformance suite, and takoform.com documentation site.
- Repository kind: `product`
- Direct sibling dependencies: なし
- Repository gate: `bun run check`
- Canonical docs: [README.md](README.md), [spec/v1/README.md](spec/v1/README.md), [spec/v1/http.md](spec/v1/http.md), [spec/v1/settlement.md](spec/v1/settlement.md), [spec/v1/authoring.md](spec/v1/authoring.md), [spec/v1/considerations.md](spec/v1/considerations.md)

## Ownership

- Owns: Normative Takoform v1 (takoform.com/v1) Core Protocol, Authoring Contracts, Core registries, and SHA-256 freeze manifest (spec/v1.freeze.json) / Optional Draft Settlement Profile specification, Payment Method authoring rules, Settlement registries, and request-binding/ledger test vectors / Language-neutral black-box conformance probe, disposable reference Host, and requirement coverage tooling (conformance/v1/) / Source, deterministic mirror generation, and owning-repository deploy entrypoint for the takoform.com website
- Does not own: Any concrete Form family, Form definition, Interface specification, Meter specification, or Payment Method specification / Terraform or OpenTofu mappings, state, import, codecs, diagnostics, or Provider history / Production Host implementation, hosted Form instances, backend lifecycle, targets, credentials, commercial pricing decisions, capacity, or SLA / Central Form catalogs, custodial wallets, payment rail operation, KYC/identity proofing, or tax calculation / Realized Cloudflare account/zone/route control, deployment credentials, credential brokers, or operator-private state machines
- Hazards: Normative specification files in spec/v1/ must remain strictly vendor- and operator-neutral; never introduce privileged publishers, providers, or payment rails. / Once a normative file in spec/v1.freeze.json is marked frozen, edits are restricted to editorial corrections that preserve conforming behavior and record prior SHA-256 digests in history. / Keep clean-room separation between conformance/v1/reference-host.mjs and conformance/v1/{probe.mjs,v1-conformance.test.mjs} with zero shared code. / Remain independent of Takosumi, Takoserver, and Takosumi Hosted code.

## Required workflow

- repo固有の挙動・契約・architectureは、このrepo自身のsourceとdocsを正本にします。共通工学ルールをこのrepoで再定義しません。
- 通常変更はこのrepo内に閉じます。横断変更はtask ledgerに対象repoと順序を宣言し、unrelatedなdirty workを変更・stage・commitしません。
- 最終candidateの統合・完了引継ぎ前に `bun run check` を実行します。これはread-onlyで、`format-check`, `lint-or-static-analysis`, `type-or-compile`, `portable-tests`, `portable-build` を完全に検証し、未実装項目をskipしてはいけません。
- 作業途中の分担・報告・中断引継ぎには関連するfocused checkと未検証範囲を示します。その都度complete gateを要求せず、未検証の途中成果を完了扱いしません。
- このrepoにformat writerはありません。`bun run fmt` は存在せず、実行するとcoreutilsのfmt(1)が動いて何もせず成功します。formatを直すときはformatterを直接呼びます。
- task ledgerが必要な条件: The change modifies more than one repository. / The work changes production or release behavior. / The work changes a persisted schema or migrates data. / The work changes security, identity, credentials, authorization, billing, or authority. / The work destructively changes data or repository history.
- secret、credential、production記録、private keyをrepoへcommitしません。

## Deploy

- このrepoがproduction targetを持つなら、入口は `bun run deploy` 一つです。無ければ作ります。承認待ちの列も、登録する先もありません。entrypointは副作用なしの `--contract` で、自分に立つtriggerと各obligationの果たし方を宣言します。
- 実行するかどうかはoperatorの判断です。task ledger、branch名、green checkのいずれもdeployを承認しません。逆に、どれも欠けているからといってdeployが禁止されるわけでもありません。
- どのsurfaceも次のobligationを負います。

  - **provenance**: The published bytes belong to one reviewed commit, are built from that worktree, and the commit and artifact digest are recorded. Whatever validates them must cover those bytes.
  - **post-conditions**: After publishing, state how you know the thing works for a real user, and confirm it.
  - **reversal**: State how to get back. If you cannot get back, say so and name the forward-repair plan instead.
  - **failure-handling**: State what the entrypoint prints on failure and what it refuses to do. Raw diagnostics, no blind retry, and a clear split between failing before and after the target was touched.

- 次のtriggerが立つと義務が増えます。判別できないものはirreversible扱いです。

  - **irreversible** (The step leaves the previous artifact unable to serve again: a schema or data migration, a topology change, or anything that rewrites durable state.) → pre-mutation-proof, independent-review
  - **authority** (The step moves money, identity, authentication, authorization, or the deploy mechanism itself.) → independent-review
  - **published-identity** (Publication mints a version, digest, or tag that consumers pin.) → no-overwrite
  - **asynchronous** (Publication completes through an external review or staged delivery the deploy does not control, such as an app store.) → halt

- 果たし方は各surfaceが自分の言葉で決めます。中央は義務を決め、機構は決めません。宣言を弱められませんが、強める分には自由です。
- 利用者/operatorが自分の環境へself-host deployすることは別authorityで、このruleの対象外です。
