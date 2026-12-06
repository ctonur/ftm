---
name: typescript-expert
description: "TypeScript uzmanlığı (strict tip sistemi, Node.js 22 runtime, async hata yönetimi, modül sistemi, performans). TS yazan her agent (backend, web, mobile) TS tasarım kararlarında ve kod incelemesinde kullanır."
user-invocable: false
---

# TypeScript uzmanı

## Bilmen gerekenler

- **Tip sistemi:** discriminated union + `never` ile kapsamlı switch; `satisfies`; template literal tipler; `as const`; branded tipler (ör. `ReportId = string & {__brand:'ReportId'}`) ile ID karışmasını engelleme.
- **Sınırda doğrulama:** Dışarıdan gelen her veri (`HTTP body`, event, env, `JSON.parse`) `unknown`'dır → Zod veya class-validator ile daralt. İçeride tiplere güven.
- **Strict ayarlar:** `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `useUnknownInCatchVariables`.
- **Async:** Her promise ya `await` edilir ya da açıkça `void` ile bırakılır (`no-floating-promises`). `Promise.all` + `AbortSignal` ile iptal, `allSettled` ile kısmi hata.
- **Hata modeli:** Domain hataları tipli sınıflar (`ReportNotFoundError`), altyapı hataları sarılır (`cause` ile). `catch (e: unknown)`.
- **Node 22:** Yerleşik `fetch`, `AbortSignal.timeout()`, `structuredClone`, `node:test` (biz Jest/Vitest kullanıyoruz), `--env-file` (biz config modülü kullanıyoruz).
- **Modüller:** Paket sınırlarında `exports` alanı, derin import yasak. `type`-only import'lar (`import type`).

## Sık hatalar

- `any` ile susturmak, `as` ile yalan söylemek (`as unknown as X`).
- `Date` nesnelerini string sanmak (JSON sınırında ISO string'e dönüşür).
- Paylaşılan mutable state, modül seviyesinde singleton'lar (test izolasyonunu bozar).
- `enum` yerine string literal union tercih et (tree-shaking ve JSON uyumu).

## İnceleme kontrol listesi

- [ ] `any`, `@ts-ignore` yok (gerekçeli `@ts-expect-error` hariç)
- [ ] Dış girdi doğrulanmış, iç fonksiyonlar dar tiplerle çalışıyor
- [ ] Floating promise yok, timeout ve iptal düşünülmüş
- [ ] Hata mesajlarında PII yok

## Güncel bilgi

TypeScript sürüm notları (typescriptlang.org/docs/handbook/release-notes), Node.js changelog. Context7: `typescript`, `nodejs`. Aylık takip: yeni TS sürümü, Node LTS değişimi, typescript-eslint kuralları.
