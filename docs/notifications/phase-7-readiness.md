# Phase 7 readiness — notifications (design and prerequisites only)

Review date: 2026-12-02. **Nothing in this document is implemented.** It records what the codebase already provides, the architecture Phase 7 should build, the security rules for push payloads and device tokens, and the decisions that are needed from the product owner before work starts.
Classes: **PASS** (foundation exists and was verified) · **WARNING** (decision/adaptation needed) · **FAIL** · **NOT VERIFIED**.

## 1. What exists today

| Foundation | State | Evidence |
|---|---|---|
| A single seam where status changes become notifications: `NotificationsService.reportStatusChanged(event)`, called **after commit**, so a delivery problem can never roll back a status change | **PASS** (log-only) | `notifications.service.ts`; unit/integration flows call it for submit and review transitions |
| Events carry only ids and statuses (`reportId`, `trackingCode`, `reporterId`, `from`, `to`) — no free text, no location, no plate | **PASS** | `StatusChangedEvent` |
| Transactional style that suits an **outbox**: atomic claims (`UPDATE … WHERE state`), `SKIP LOCKED`-ready indexes, idempotency keys, audit rows in the same transaction | **PASS** | upload `claim`, report create/submit |
| A proven durable-job pattern without a queue broker (DB status + sweep + metrics) | **PASS** | thumbnail processing ([media-processing](../media/media-processing.md)) |
| Least-privilege DB role with **explicit grants** per table | **PASS** — new tables must be added to `app-role-grants.sql` (deny-by-default makes forgetting visible in the tests) |
| UUIDv7 ids, UTC timestamps, rate limiting, trace/correlation ids, Prometheus metrics, env validation | **PASS** | this review |
| Worker-process design (same image, own entry point, no inbound network) | designed, not built | [media-processing](../media/media-processing.md) §3 |
| Mobile: permission handling patterns, settings store | the "notifications" switch in settings is **in-memory only and sent nowhere** | **WARNING** — must become server-side preferences |

## 2. Target architecture

```mermaid
flowchart LR
  tx[Status change transaction] -- "same TX" --> ob[(notifications + deliveries<br/>outbox rows)]
  ob --> w[Notification worker<br/>polls SKIP LOCKED]
  w --> inapp[In-app channel<br/>= the stored row]
  w -- "retry · back-off · circuit breaker" --> fcm[FCM adapter]
  w --> apns[APNs adapter]
  fcm -. "internet egress<br/>(worker only)" .-> g[(Google FCM)]
  apns -.-> a[(Apple APNs)]
  app[Mobile app] -- "GET /notifications · unread count · read" --> api[API]
  app -- "register / remove device" --> api
  api --> ob
```

**Why an outbox:** the notification rows are written in the **same database transaction** as the status change, so a notification exists if and only if the change committed; the worker delivers asynchronously; provider outages only delay *push*, never the in-app inbox or the workflow.

### Data model (proposal — SQL sketch, new migration + grants + rollback script)

| Table | Columns (all ids UUIDv7, times `timestamptz`) | Rules |
|---|---|---|
| `notifications` | `id`, `user_id → users`, `type` (enum: `report_status_changed`, …), `report_id → reports` (nullable, reference only), `data jsonb` (**allow-listed keys only**), `dedupe_key` **unique**, `created_at`, `read_at` | one row per user-visible notification = the in-app inbox; `dedupe_key = '<type>:<reportId>:<toStatus>:<userId>'` prevents duplicates when a transition is retried |
| `notification_preferences` | `user_id`, `channel` (`push`,`in_app`), `type`, `enabled`, quiet hours | defaults on; changes are audited; **replaces** the in-memory settings switch |
| `devices` | `id`, `user_id`, `platform` (`android`,`ios`), `provider` (`fcm`,`apns`), `token_ciphertext`, `token_hash` **unique**, `app_version`, `last_seen_at`, `revoked_at` | token encrypted at rest; lookups by hash; ≤ 10 active devices per user; the same token registered by another user **moves** to that user (device hand-over) |
| `notification_deliveries` | `id`, `notification_id`, `device_id` (nullable for in-app), `channel`, `status` (`pending`,`sending`,`sent`,`failed`,`dead`), `attempts`, `next_attempt_at`, `last_error_code`, `provider_message_id`, `sent_at` | claimed with `FOR UPDATE SKIP LOCKED`; index `(status, next_attempt_at)`; **append-only history** is optional |

### Provider abstraction

```ts
interface NotificationProvider {
  readonly channel: 'fcm' | 'apns' | 'in_app';
  send(delivery: Delivery, payload: PushPayload): Promise<SendResult>;   // { ok } | { retryable: true, reason } | { permanent: 'invalid_token' | 'unregistered' | … }
}
```

`InAppProvider` is a no-op (the row *is* the delivery); `FcmProvider` (HTTP v1, service-account OAuth) and `ApnsProvider` (token-based `.p8`, HTTP/2) are adapters behind the same interface, selected by configuration, individually disable-able. Permanent errors **revoke the device**; transient errors retry with exponential back-off and jitter (e.g. 1 min, 5, 30, 2 h, 12 h), then `dead` (dead-letter: visible, counted, alertable, manually re-queueable). A **circuit breaker per provider** stops hammering an outage. Collapse keys (`collapse_key` / `apns-collapse-id` = report id) stop several updates from piling up on a phone.

### API surface (all authenticated; every operation restricted to the caller's own rows, 404 otherwise)

`GET /notifications` (keyset pagination, `unread` filter) · `GET /notifications/unread-count` · `POST /notifications/{notificationId}/read` · `POST /notifications/read-all` · `GET/PUT /notification-preferences` · `POST /devices` (register: platform, provider, token) · `DELETE /devices/{deviceId}` (idempotent) · admin-only: list `dead` deliveries and re-queue. Device tokens are **write-only**: never returned by any endpoint.

## 3. Security rules (binding for Phase 7)

| Rule | Why / how to verify |
|---|---|
| **No sensitive personal information in push payloads.** Allow-list only: `notificationId`, `type`, `reportId`; generic localised text ("Bildiriminizle ilgili bir güncelleme var"). Never names, e-mail, **licence plates**, addresses/coordinates, descriptions, rejection reasons, evidence names or even the new status wording. The app fetches the detail **after authentication** | payloads cross Google/Apple servers and appear on lock screens; test: serialise every `type` and fail if any non-allow-listed key or any plate-like/coordinate-like string appears |
| **No plate data anywhere in the notification tables or logs** (AI output contains plates in a later phase) | schema review + log redaction list includes device tokens |
| **Device tokens are credentials:** encrypted at rest (application-level AES-GCM, key from the secret store, or `pgcrypto`), hashed for lookup, never logged or returned, revoked on logout/uninstall errors, deleted with the account | tests: token not in any response/log; backup contains only ciphertext |
| **Authorized registration and removal:** JWT user only; a user can remove only their own devices; token re-registration by another user reassigns it (no push to the previous owner) | IDOR matrix like `security.int-spec` |
| Push credentials (FCM service-account JSON, APNs `.p8`) are secrets: env/secret manager, minimal scopes, rotation procedure | `check:secrets` rule extended |
| **Egress:** the stack's networks have no internet. Only the notification **worker** gets an egress path to `fcm.googleapis.com` and `api.push.apple.com` (a dedicated network/NetworkPolicy); API pods stay without egress | `infra:verify` check "api has no outbound internet" must keep passing |
| Rate limits on registration and read endpoints; per-user cap on pending deliveries | `RateLimitGuard` already in place |

## 4. Failure behaviour — the app must work without Firebase/Apple

| Situation | Required behaviour |
|---|---|
| FCM/APNs unreachable or misconfigured | status changes, in-app inbox and unread counter work unchanged; deliveries retry then become `dead`; **readiness must not depend on providers** (provider health is a separate metric/endpoint) |
| No push permission / token | in-app inbox only; the app polls `unread-count` on foreground and offers pull-to-refresh |
| Provider rejects a token | device revoked silently; user is not told; the next app start registers a new token |
| Worker down | outbox grows; nothing is lost; alert on `pending` age |
| Duplicate trigger | `dedupe_key` unique + claim → one notification, one delivery per device |

Metrics to add: `tg_notifications_created_total{type}`, `tg_deliveries_total{provider,status}`, `tg_delivery_attempt_seconds`, `tg_delivery_pending_age_seconds`, `tg_delivery_dead_total`.

## 5. Mobile prerequisites

`expo-notifications` with **native device tokens** (`getDevicePushTokenAsync`) — *not* the Expo push service (another third-party processor); Android 13+ `POST_NOTIFICATIONS` permission and notification channel; iOS permission prompt and APNs entitlement (Apple developer account); token refresh listener; deep link from a tap to the report **only after login**; foreground display rules; the settings switches become server-side preferences with a persisted consent record.
A build with push capabilities needs a development client / EAS build (not Expo Go) — **not testable in this environment** (no Xcode/Android SDK, no Firebase project, no Apple credentials).

## 6. Decisions needed before Phase 7 starts

| # | Decision | Owner |
|---|---|---|
| 1 | **Is push via FCM/APNs acceptable at all** (cross-border processors, KVKK)? Alternatives: in-app inbox only; UnifiedPush/ntfy for Android (iOS has no equivalent — APNs is mandatory for background delivery) | product owner + data-protection officer |
| 2 | Do a Firebase project and Apple developer credentials exist, and who holds them? | product owner |
| 3 | Notification content policy (which events notify, generic wording in Turkish) and consent/notice text | product + legal |
| 4 | Retention of notifications and delivery history (proposal: inbox 1 year, deliveries 30–90 days) | data controller |
| 5 | Network design for the worker's egress (separate network vs. forward proxy with allow-list) | operations |
| 6 | Whether the reviewer console (not built) also needs notifications | product owner |

## 7. Readiness verdict

| Area | Class |
|---|---|
| Seam after commit, ids-only events, outbox-friendly patterns, durable-job pattern, DB role/grants model, metrics/rate-limit/trace foundations | **PASS** |
| Mobile settings are not persisted; no push permission flow; no device registration | **WARNING** (Phase 7 work) |
| Provider choice, credentials, legal basis, egress design | **WARNING** (decisions above) |
| Behaviour of FCM/APNs adapters, token lifecycle on real devices | **NOT VERIFIED** (nothing was built or tested) |

**Decision: the project is technically ready to start Phase 7** — no blocking defect in the reporting workflow, data integrity or security remains — **provided decisions 1–3 are made first**; they change the design (a push-less variant is a strict subset of this one).
