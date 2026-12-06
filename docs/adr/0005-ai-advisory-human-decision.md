# ADR-0005: AI is advisory; humans make every decision

- Status: Accepted
- Date: 2026-11-14

## Context

Automated enforcement decisions carry legal, fairness and accuracy risks (misread plates, misclassified
behaviour). Citizens' reports also need protection against abuse.

## Decision

- AI output (plate text, vehicle type, candidate violation, confidence) is stored as a **suggestion** linked to
  the report, with model name/version.
- **No component may issue a fine, penalty or final legal decision automatically.** The domain model contains
  no such state (`REPORT_STATUSES` in `@trafik-gozu/shared-types`; enforced by a unit test).
- Moving a report out of `under_review` requires an authenticated human reviewer; the decision, reviewer
  identity and timestamp are written to an append-only audit log.
- The mobile app tells users this explicitly (Home → Bilgilendirme).

## Consequences

- Admin web must present AI suggestions as such, including confidence, and allow overriding them.
- Accuracy metrics and bias checks are required before AI suggestions are shown to reviewers.
