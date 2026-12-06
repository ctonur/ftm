---
name: react-web-expert
description: "React 19 + Vite web uzmanlığı ve modern web platformu (Baseline özellikleri, erişilebilirlik, CSP, performans, TanStack Query/Table, OIDC SPA güvenliği). web agent'ı admin-web tasarımı ve incelemesinde kullanır. CSS/HTML/JS kararlarında Chrome Modern Web Guidance ile birlikte kullanılır."
user-invocable: false
---

# React web uzmanı

## Bilmen gerekenler

- **React 19:** Actions, `useActionState`, `useOptimistic`, `use()`. Gereksiz `useEffect` yerine türetilmiş state kullanılır. Sunucu durumu TanStack Query'de (`staleTime`, `invalidateQueries`, optimistic update).
- **Modern platform (önce native çözüm):** `<dialog>` ve Popover API (modal ve menüler), container queries, `:has()`, CSS nesting, `@layer`, View Transitions, `structuredClone`, `AbortController`. Hedef: **Baseline Widely available**. Daha yeni bir özellik kullanılacaksa fallback yazılır. Ayrıntılar için **Chrome Modern Web Guidance** skill'ine danış.
- **Erişilebilirlik (WCAG 2.2 AA):** Semantik HTML önce, ARIA sonra. Klavye ile tam kullanım, görünür odak, renk kontrastı. Radix/shadcn bileşenleri bunu temel olarak sağlar, ama özel bileşenler (video overlay, harita) ayrıca test edilir.
- **Güvenlik:** CSP (inline script yok), token bellekte (oidc-client-ts), `dangerouslySetInnerHTML` yasak, dış link'lerde `rel="noopener noreferrer"`, admin işlemlerinde yeniden onay.
- **Performans:** Route bazlı kod bölme (`lazy`), büyük tabloda sanallaştırma (TanStack Virtual), Monaco ve MapLibre'yi lazy yükleme, Core Web Vitals (INP!).
- **Canvas overlay:** `devicePixelRatio` ölçekleme, video `timeupdate` yerine `requestVideoFrameCallback`.

## Sık hatalar

- Her şeyi global state'e koymak.
- Effect zincirleri (birbirini tetikleyen `useEffect`'ler).
- Modal için div + JS (native `<dialog>` daha erişilebilir).
- UI'da rol gizlemeyi yetki sanmak.

## İnceleme kontrol listesi

- [ ] Klavye ve ekran okuyucu ile ana akış çalışıyor
- [ ] CSP ihlali yok, token storage'a yazılmıyor
- [ ] Büyük bağımlılıklar lazy yükleniyor
- [ ] Baseline hedefinin dışındaki özellikler için fallback var

## Güncel bilgi

react.dev, vite.dev, tanstack.com, web.dev/baseline, developer.chrome.com/docs/modern-web-guidance. Context7: `react`, `vite`, `tanstack-query`. Aylık takip: Baseline'a yeni giren özellikler, React ve Vite sürümleri.
