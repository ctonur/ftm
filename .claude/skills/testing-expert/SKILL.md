---
name: testing-expert
description: "Test mühendisliği uzmanlığı (test piramidi, Jest/Vitest, pytest, Testcontainers, contract testing, Playwright, Maestro, flaky test yönetimi, test verisi, coverage'ın doğru yorumu). qa agent'ı ve test yazan her agent kullanır."
user-invocable: false
---

# Test mühendisliği uzmanı

## Bilmen gerekenler

- **Piramit:** Çok unit (saf mantık: state machine, kural motoru, öncelik puanı) → orta integration (gerçek Postgres ve RabbitMQ, Testcontainers) → az E2E (kritik kullanıcı akışları).
- **İyi test:** Davranışı test eder, implementasyonu değil. AAA (Arrange-Act-Assert) yapısı, tek sebeple kırılır, isim senaryoyu anlatır (`rejects transition from DRAFT to VERIFIED`).
- **Mock politikası:** Kendi kodunun sınırlarında mock kullanılabilir, 3. parti altyapı (DB, broker) integration testte gerçek olur. Zaman (`useFakeTimers`, `freezegun`) ve rastgelelik kontrol edilir.
- **Tablo tabanlı testler:** Durum makinesi geçiş matrisi, kural motoru (örtüşme, süre), öncelik formülü.
- **Contract:** OpenAPI → Schemathesis (property-based fuzz). Event şemaları JSON Schema doğrulamasıyla. Sözleşme değişikliğinde oasdiff.
- **Güvenlik testleri:** Yetkisiz rol → 403, başkasının kaydı → 404, imzasız veya eski nonce'lu yükleme → red, aşırı boyut → 413.
- **E2E:** Playwright (web, trace viewer), Maestro (mobil, YAML akışlar). Test kullanıcıları seed'den gelir, testler birbirinden bağımsızdır.
- **Flaky:** Sebepler: zamanlama, paylaşılan durum, sıra bağımlılığı, ağ. Çözüm: deterministik bekleme (event veya poll ile), izolasyon. Karantinaya alınan test görevle takip edilir.
- **Coverage:** Yeni kodda eşik uygulanır. Satır coverage'ı kalite değildir. Dal coverage'ı ve mutation testing (Stryker / mutmut) kritik modüllerde kullanılır.

## Sık hatalar

- Testte `sleep` ile beklemek.
- Production koduna sadece test için kod eklemek.
- E2E ile unit'in işini yapmak (yavaş ve kırılgan).
- Hata yolunu (retry, DLQ, timeout) hiç test etmemek.

## İnceleme kontrol listesi

- [ ] Mutlu yol + en az 2 hata yolu
- [ ] Yetki ve sahiplik negatif testleri
- [ ] Testler izole, sıradan bağımsız, tekrarlanabilir
- [ ] Flaky değil (3 tekrar)

## Güncel bilgi

jestjs.io, vitest.dev, docs.pytest.org, testcontainers.com, playwright.dev, maestro.mobile.dev, schemathesis.readthedocs.io. Context7: `vitest`, `playwright`, `pytest`, `testcontainers`. Aylık takip: test araçlarının sürüm notları.
