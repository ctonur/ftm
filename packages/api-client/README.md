# @trafik-gozu/api-client
Typed `fetch`-based client for `services/api` (`/api/v1`). Unwraps the `{ data, meta }` envelope and maps `{ error }` to `ApiError` (status, code, details, correlationId). Async token provider + one automatic refresh/retry on `401 TOKEN_EXPIRED` (`onTokenExpired`). Used by the mobile app (`src/lib/api.ts`).
