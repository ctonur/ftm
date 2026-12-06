# ADR-0003: On-premise first; no external AI inference APIs

- Status: Accepted
- Date: 2026-11-14

## Context

Evidence contains personal data (faces, plates, locations). KVKK and public-sector requirements favour keeping
data under the operator's control. The operator must be able to run the whole system without a cloud contract.

## Decision

- Deployment target is **on-premise**. Local development mirrors it with Docker Compose.
- **No mandatory cloud dependencies** (no managed DBs, cloud storage, push/analytics SDKs required to run).
- **No OpenAI API, no Anthropic API, no external AI inference APIs.** AI features use self-hosted open models
  running in `services/ai-service` on operator hardware.
- Object storage is S3-compatible (MinIO) so the code is not tied to a provider.

## Consequences

- Model selection must consider licence (commercial/public use), hardware (CPU/GPU) and Turkish plate formats.
- Mobile push notifications need an on-prem-compatible strategy (decision deferred; may require an ADR on
  APNs/FCM trade-offs since OS vendors control delivery).
- `scripts/check-secrets.mjs` flags OpenAI/Anthropic-style keys as an additional guard.
