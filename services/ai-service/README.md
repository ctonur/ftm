# services/ai-service – On-premise evidence analysis

**Status: not implemented (planned for a later phase).** Placeholder created in Phase 1.

Responsibilities (advisory only): licence-plate detection, vehicle detection, candidate violation classification.

Hard rules (ADR-0003, ADR-0005):
- Inference runs **locally** with self-hosted open models. No OpenAI / Anthropic / external inference APIs.
- Output is a *suggestion with confidence*, stored for a human reviewer. It never issues fines or final decisions.
