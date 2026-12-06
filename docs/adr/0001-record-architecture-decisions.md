# ADR-0001: Record architecture decisions

- Status: Accepted
- Date: 2026-11-14

## Context

Trafik Gözü is a public-service system that handles personal data and supports legal processes. Decisions must
be traceable for auditors and new team members.

## Decision

We record significant decisions as Markdown ADRs in `docs/adr/`, numbered sequentially, using `template.md`.
ADRs are immutable once accepted; changes are made by a new ADR that supersedes the old one.

## Consequences

- Every phase starts by reading relevant ADRs.
- PRs introducing hard-to-reverse choices must include an ADR.
