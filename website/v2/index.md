---
title: Host API v2
description: Identify the published Host API v2 specification, cite its English sections, and find implementation and conformance guidance.
---

# Host API v2 {#v2}

Host API v2 is the published common HTTP specification identified by `forms.takoform.com/v2`. Its standard API root is `/apis/forms.takoform.com/v2`; a client uses the actual `baseUrl` returned by the Host's [Discovery](/spec/host-api/v2/http#discovery). The API defines how a Host manages Resources; each exact Form URL defines the Resource-specific contract. A client needs both.

## Read the specification and cite sections {#chapters}

The three English documents below are the normative specification. Their bytes are named by the [v2 freeze record](https://github.com/tako0614/takoform/blob/main/spec/host-api/v2.freeze.json). This `/v2/` entry and the implementation guides can improve without changing those requirements.

| Document | Find requirements for | English source |
| --- | --- | --- |
| [Overview and concepts](/spec/host-api/v2/) | Terms, Form and Host responsibilities, identity, compatibility, and [conformance claims](/spec/host-api/v2/#conformance) | [Source](/_source/host-api/v2/README.md.txt) |
| [HTTP API](/spec/host-api/v2/http) | [Endpoint index](/spec/host-api/v2/http#endpoints), requests, authorization, generations, [retries](/spec/host-api/v2/http#retry), errors, and [Host conformance](/spec/host-api/v2/http#conformance) | [Source](/_source/host-api/v2/http.md.txt) |
| [Form requirements](/spec/host-api/v2/forms) | The resource-specific contract an author publishes at an [exact Form URL](/spec/host-api/v2/forms#publication), lifecycle, support, and [author checklist](/spec/host-api/v2/forms#author-checklist) | [Source](/_source/host-api/v2/forms.md.txt) |

The overview, HTTP API, and Form requirements are normative. Examples and migration guidance explain the specification. Cite a requirement with the API identifier, document, and section link—for example, `forms.takoform.com/v2`, [HTTP API §6: Retry and retention](/spec/host-api/v2/http#retry). A Form URL and a client's software version have separate identities; neither changes the API version.

[Request and response examples](/spec/host-api/v2/examples) illustrate a fictional Host and Form, including lost responses and failure recovery. [Migration from v1](/spec/host-api/v2/migration) lists decisions for an explicit transition. Both are informative; their example domains are not a running Host or published Form.

## Publication and availability {#available}

This site serves the three raw English normative sources linked above, plus the informative examples and migration guide. It runs no Host or Form catalog. The repository's [Go libraries and CLI tools](/v1/#go) implement v1; it supplies no v2 client library, reference Host, or JSON Schema. For a real v2 request, obtain a Host origin and an exact Form URL, then check [Discovery and support](/use/#host). Document publication alone establishes neither Host availability nor Form support.

## Conformance and verification {#conformance}

Common API conformance and conformance to an exact Form are separate claims. A Host must satisfy the [common HTTP requirements](/spec/host-api/v2/http#conformance), including authorization, generations, response loss, process restart, and partial effects, and must implement every required operation of each Form it reports as supported. Advertised optional capabilities carry their own requirements. The [overview's conformance section](/spec/host-api/v2/#conformance) explains what a claim should identify.

The repository provides a caller-driven [HTTP baseline probe](/host-api/#check) and its [source and limits](https://github.com/tako0614/takoform/tree/main/conformance/v2). It checks a bounded request sequence against a disposable Form fixture supplied by the caller. A pass does not establish full Host or Form conformance: restart, fault, concurrency, principal isolation, and Form-specific behavior need separate evidence. Source publication or a local test is not proof that a particular Host is available or supports an exact Form URL.

## Corrections and implementation paths {#corrections}

Report a suspected error or unclear section in the [Takoform issue tracker](https://github.com/tako0614/takoform/issues), naming the API identifier, document, section link, and exact Form URL when relevant. The [publication and change guide](https://github.com/tako0614/takoform/blob/main/spec/publication-freeze.md) explains why an informative correction cannot reinterpret the frozen normative text; a change to protocol meaning requires another API major.

For implementation, keep the normative section above open beside the appropriate guide. [Guides by role](/guides/) gives the full path; the [v2 glossary](/glossary) defines terms.

## Suggested reading order {#reading}

- **Users:** [Getting started](/start/) follows one Resource over HTTP; [Using v2](/use/) shows how to check a real Host and exact Form URL before choosing a client.
- **Client implementers:** [Getting started](/start/) shows the exchanges; [Implementing a client](/client/) covers durable intent and recovery, with the [HTTP retry contract](/spec/host-api/v2/http#retry) for exact behavior.
- **Form authors:** [The v2 model](/model/) sets the boundary; [Create a Form](/authoring/) leads to the normative [Form requirements](/spec/host-api/v2/forms).
- **Host implementers:** [Implementing a Host](/host-api/) connects accepted work to durable state; return to the [HTTP API](/spec/host-api/v2/http) and each exact Form, then [check the Host](/host-api/#check).
