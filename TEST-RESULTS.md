# Tracking Engine v1.1 — Gerçek Kamera Kabul Testi Sonuçları

**Genel İlerleme:** `0 / 10` (Henüz gerçek cihazda yürütülmedi)  
**Kritik Kabul Kriteri:** İki benzer nesne testinde **ID Switch = 0** ve **False Positive = 0**. Sistem emin değilse `lost` kalabilir; yanlış nesneye atlaması kabul edilmez.

> [!NOTE]
> Otomatik birim ve sentetik entegrasyon testleri (`npm test`: 11/11) bu dosyadaki gerçek kamera kabul testlerinin yerine geçmez; yalnızca kod bütünlüğünü ve temel algoritmik doğruluğu doğrular.

---

## Ortam ve Özet Ölçüm Tablosu

| Ölçüm | Hedef | Safari (MacBook Air M4) | Chrome (MacBook Air M4) |
| :--- | :--- | :--- | :--- |
| **Ortalama FPS** | 30–60 FPS (hafif takip) | _Ölçülmedi_ | _Ölçülmedi_ |
| **P95 İşlem Süresi** | Düşük gecikme (ms) | _Ölçülmedi_ | _Ölçülmedi_ |
| **Re-ID Süresi** | Kaybolma sonrası ms | _Ölçülmedi_ | _Ölçülmedi_ |
| **ID Switch Sayısı** | **0** | _Ölçülmedi_ | _Ölçülmedi_ |
| **False Positive Sayısı** | **0** (çeldirici testinde) | _Ölçülmedi_ | _Ölçülmedi_ |
| **Bellek (Başlangıç → 30 dk)** | Belirgin sızıntı yok (MB) | _Ölçülmedi_ | _Ölçülmedi_ |

---

## Kabul Testi Kayıtları (10 Senaryo)

### 1. Normal nesne tanıma
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD (örn. 640×480)_
- **Işık koşulları:** _TBD_
- **Test edilen nesneler:** _TBD_
- **Beklenen sonuç:** Nesne sağ üst hedef alanına getirildiğinde 1–2 saniyede profil oluşturulur, hedef alanı kaybolur ve tam kare takip başlar.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Re-ID süresi / ID Switch / False Positive:** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_

### 2. İki benzer kırmızı raket (Kritik)
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD_
- **Işık koşulları:** _TBD_
- **Test edilen nesneler:** İki adet benzer kırmızı masa tenisi raketi (Raket A tanıtılır, Raket B çeldirici olarak gösterilir)
- **Beklenen sonuç:** Raket A kadrajdan çıkıp yalnızca Raket B kaldığında sistem Raket B'ye kilitlenmemeli (`lost` kalmalı); **ID Switch = 0**, **False Positive = 0**.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Re-ID süresi / ID Switch / False Positive:** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_

### 3. Hızlı sağ-sol hareket
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD_
- **Işık koşulları:** _TBD_
- **Test edilen nesneler:** _TBD_
- **Beklenen sonuç:** Takip kutusu hızlı süpürme hareketinde nesneden kopmamalı; geçici kopma olursa Re-ID ile aynı `objectId` geri kazanılmalı.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Re-ID süresi / ID Switch / False Positive:** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_

### 4. 90° ve 180° dönme
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD_
- **Işık koşulları:** _TBD_
- **Test edilen nesneler:** _TBD_
- **Beklenen sonuç:** Nesne 90° ve 180° döndürüldüğünde `angle` güncellenmeli ve `objectId` korunmalıdır.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Re-ID süresi / ID Switch / False Positive:** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_

### 5. El ile kısmi kapatma
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD_
- **Işık koşulları:** _TBD_
- **Test edilen nesneler:** _TBD_
- **Beklenen sonuç:** Kısmi kapanmada profil güncellemesi bloke edilmeli (`Online Profile Update: BLOCKED`), ele veya arka plana kimlik kayması olmamalı.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Re-ID süresi / ID Switch / False Positive:** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_

### 6. Kadrajdan çıkma ve geri gelme
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD_
- **Işık koşulları:** _TBD_
- **Test edilen nesneler:** _TBD_
- **Beklenen sonuç:** Kadraj dışında `lost` durumuna geçmeli, farklı bir konumdan geri girdiğinde aynı `objectId` ile tam kare Re-ID üzerinden kilitlenmelidir.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Re-ID süresi / ID Switch / False Positive:** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_

### 7. Ani ışık değişimi
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD_
- **Işık koşulları:** _TBD (oda ışığı kapatma/açma veya pencere ışığı)_
- **Test edilen nesneler:** _TBD_
- **Beklenen sonuç:** Yanlış nesne kabul edilmemeli; güvensiz koşullarda profil güncellemesi engellenmelidir.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Re-ID süresi / ID Switch / False Positive:** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_

### 8. İnternetsiz yeniden açılış
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD_
- **Işık koşulları:** _TBD_
- **Test edilen nesneler:** _TBD_
- **Beklenen sonuç:** İlk çalıştırma sonrası tarayıcı tamamen kapatılıp internet kesildiğinde önbelleklenmiş kaynaklarla uygulama yeniden açılıp çalışabilmelidir.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Re-ID süresi / ID Switch / False Positive:** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_

### 9. 30 dakika kesintisiz çalışma
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD_
- **Işık koşulları:** _TBD_
- **Test edilen nesneler:** _TBD_
- **Beklenen sonuç:** Başlangıç ve 30. dakika bellek kullanımı ile FPS değerleri kararlı kalmalı; kimlik kayması olmamalı.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Bellek (Başlangıç / 30 dk):** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_

### 10. Safari ve Chrome karşılaştırması
- **Test cihazı ve tarayıcı sürümü:** _TBD_
- **Kamera çözünürlüğü:** _TBD_
- **Işık koşulları:** _TBD_
- **Test edilen nesneler:** _TBD_
- **Beklenen sonuç:** Her iki tarayıcıda kamera izinleri, aynalama, otomatik enrollment ve tam kare Re-ID tutarlı çalışmalıdır.
- **Gerçek sonuç:** _TBD_
- **FPS ve işlem süreleri (Ort. FPS / P95 ms):** _TBD_
- **Re-ID süresi / ID Switch / False Positive:** _TBD_
- **Durum:** `[ ] Başarılı  [ ] Başarısız  [x] Test Edilmedi`
- **Hata kaydı:** _Yok_
