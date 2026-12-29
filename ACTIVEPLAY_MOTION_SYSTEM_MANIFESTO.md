# ACTIVEPLAY MOTION SYSTEM

## Ürün Vizyonu, Teknik Manifesto ve Antigravity Ana Geliştirme Talimatı

**İlk hedef:** v0.1 --- Live Body Tracking\
**Belge rolü:** Projenin bağlayıcı ürün ve mühendislik manifestosu.

------------------------------------------------------------------------

# 1. Antigravity için ana talimat

Bu belgeyi projenin temel ürün vizyonu, mimari ilkeleri, teknik
sınırları ve geliştirme sırasını tanımlayan ana referans olarak kabul
et.

**İlk görevin kod yazmak değildir.** Önce mevcut çalışma alanını,
repository'leri, geliştirme ortamını ve özellikle daha önce
geliştirilmiş `tracking-engine` projesini incele. Mevcut kodu, API'leri,
bağımlılıkları, testleri ve gerçek çalışma durumunu anlamadan yeni
mimari kurma veya dosyaları değiştirme.

İlk aşamada: 1. Mevcut çalışma alanını ve repository yapısını denetle.
2. `tracking-engine` projesinin kaynak kodunu, katmanlarını, public
API'sini, bağımlılıklarını ve testlerini incele. 3. Testlerle
doğrulanmış davranışları, henüz test edilmemiş iddialardan ayır. 4.
Mevcut teknoloji yığınını belirle; gerekçesiz teknoloji değişikliği veya
yeniden kurulum yapma. 5. Bu manifestoyla mevcut durum arasındaki
farkları çıkar. 6. v0.1 mimarisini, riskleri, test planını ve aşamalı
uygulama planını raporla. 7. Bu raporu sunmadan kod değişikliğine
başlama.

Kullanıcı onayı olmadan kapsamı büyütme, oyun geliştirme, Tracking
Engine'i yeniden yazma veya büyük mimari değişiklikler yapma. SOLID,
DRY, KISS, modülerlik, test edilebilirlik, performans ve
sürdürülebilirlik esaslarına uy. Sentetik test başarısını gerçek kamera
doğrulaması gibi sunma.

# 2. Ürün vizyonu

ActivePlay'in ilk amacı eğitsel oyun geliştirmek değildir. Amaç, **insan
bedenini bilgisayarın anlayabileceği genel amaçlı bir dijital kontrol
arayüzüne dönüştürmektir.**

Kullanıcı kamera karşısında hareket ettiğinde ekrandaki dijital karakter
kendi bedenini taklit etmelidir. Temel etkileşim aracı kamera ve
bedendir; kumanda, joystick veya klavye değildir.

Ürün fikri Nintendo Wii'nin hareket temelli etkileşiminden ilham alır;
ancak kumandasız, kamera tabanlı ve daha sade bir deneyim hedefler.
İleride görsel dünya Bluey benzeri yumuşak, sıcak ve hayal gücüne alan
bırakan bir estetiğe ilerleyebilir. Bu görsel yön ilk teknik sürümün
kapsamı değildir.

**Temel ürün cümlesi: Ekranın karşısında oturup karakteri kontrol etmek
yerine, bedenimizi kullanarak ekranın içindeki dünyayla etkileşime
girmek.**

İlk sürümde oyun, eğitim, puan, ödül, karakter kişiselleştirme veya oyun
ekonomisi geliştirme. Önce bedenin güvenilir biçimde algılanmasını ve
dijital karşılığının üretilmesini kanıtla.

# 3. Teknik adlandırma

Projenin genel adı **ActivePlay Motion System** olacaktır.

-   **Computer Vision:** Kamera görüntüsünden insan bedenini ve
    eklemlerini algılama.
-   **Pose Estimation:** Bedenin iskelet/eklem noktalarını tahmin etme.
-   **Motion Tracking:** Bu noktaları zaman içinde takip etme.
-   **Motion Engine:** Ham takip verisini filtreleme, normalize etme,
    yorumlama ve standart kontrole dönüştürme.
-   **Avatar Engine:** Hareket verisini ekrandaki dijital karaktere
    aktarma.
-   **Motion Output API:** Diğer uygulamaların tüketebileceği kararlı
    veri sözleşmesi.

Bu sorumlulukları birbirine karıştırma.

# 4. Kapsam ve ürün kararları

  Konu                      Karar
  ------------------------- ----------------------------------------------------
  Kamera                    Dahili kamera ve harici USB kamera
  İlk oyuncu kapsamı        Tek kişi
  Gelecek kapsam            Çok oyunculu kullanıma genişleyebilir mimari
  Etkileşim                 Beden, el, kol; ileride fiziksel nesneler
  İlk görsel çıktı          2D iskelet ve basit çöp adam
  Gelecek görsel yaklaşım   İhtiyaç olursa 2D/3D avatar
  Öncelik                   Doğru, kararlı ve düşük gecikmeli hareket aktarımı
  Veri işleme               Yerel cihazda, local-first
  İnternet                  İlk prototipte zorunlu değil
  Oyun                      İlk sürümde yok

## v0.1 kapsamı

**ActivePlay Motion System v0.1 --- Live Body Tracking**

Tek kişinin kamera karşısında durduğu, sistemin bedenini ve eklemlerini
gerçek zamanlı takip ettiği, iskeletini çizdiği ve aynı hareketleri
basit bir dijital çöp adama aktardığı çalışan prototip.

## Şimdilik kapsam dışı

-   Oyunlar ve oyun kütüphanesi
-   Matematik, harf, İngilizce veya eğitim içeriği
-   Skor, seviye, rozet ve ödül sistemi
-   Çok oyunculu takip
-   Karmaşık karakter tasarımı
-   Oyun fiziği
-   Bulut hesabı, çevrimiçi kullanıcı sistemi veya backend
-   Nesne/raket takibini Human Vision ile birleştirme
-   Mobil uygulama

Gelecekte gerekebilir diye bugünden gereksiz altyapı veya soyutlama
kurma.

# 5. Yüksek seviyeli mimari

``` text
Camera Input
    |
    v
Human Vision
    |
    v
Pose / Hand Landmarks
    |
    v
Motion Engine
    |
    +--> Continuous Controls
    |
    +--> Discrete Motion Events
    |
    v
Motion Output API
    |
    +--> Avatar Engine
    +--> Debug / Telemetry
    +--> Future Applications
```

## 5.1 Camera Input

Sorumluluklar: - Dahili ve harici kameraları listelemek. - Kamera
seçimini sağlamak. - İzin, başlatma, durdurma ve yeniden başlatmayı
yönetmek. - Çözünürlük ve kare hızı seçeneklerini ele almak. - Kamera
bağlantısı kesilince toparlanmak. - Ekrandan çıkıldığında stream ve
track kaynaklarını serbest bırakmak.

Kamera soyutlaması fiziksel kamera türünü üst katmanlardan gizlemelidir.
Kamera akışının tek bir sahibi olmalı; aynı görüntü için gereksiz ayrı
stream açılmamalıdır.

## 5.2 Human Vision

İlk sürümde tek kişinin bedenini algılayan uygun bir pose-estimation
çözümü kullan. El takibi mimaride düşünülmeli ancak v0.1'de pose takibi
önceliklidir.

MediaPipe Tasks Vision değerlendirilebilir. Teknoloji seçimini tarayıcı
uyumluluğu, lisans, performans, model yükleme maliyeti ve bakım
üzerinden doğrula; popüler olduğu için seçme.

Sorumluluklar: - Beden landmark'larını üretmek. - Her noktanın
confidence/visibility bilgisini taşımak. - Kare zaman damgasını
korumak. - Model başlatma ve hata durumlarını yönetmek. - İşleme
sıklığını ve kaynak tüketimini ölçmek.

Ham kamera görüntüsünü Motion Engine'e taşımak yerine normalize edilmiş
landmark verisi aktar.

## 5.3 Motion Engine

Sistemin merkezî bileşenidir. Vision modelinin ham landmark'ları
doğrudan avatar veya uygulama tarafından kullanılmamalıdır.

Sorumluluklar: - Landmark doğrulama - Koordinat normalizasyonu -
Ayna/ekran koordinat sistemi yönetimi - Gürültü filtreleme ve zamansal
yumuşatma - Hız ve yön hesaplama - Beden merkezi ve yönelimi -
Kalibrasyon - Confidence yönetimi - Takip kaybı ve yeniden edinim
durumları - Hareket tanıma - Tekrarlanan olayları engelleme - Standart
çıktı üretme

One Euro Filter gibi düşük gecikmeli filtreleri değerlendir. Aşırı
yumuşatma gecikmeyi artırır; jitter ve latency birlikte ölçülmelidir.

### Continuous Controls

Bedenin sürekli değişen durumunu temsil eder: - Baş, omuz, dirsek,
el/bilek konumları - Kalça merkezi - Diz, ayak/ayak bileği konumları -
Gövde merkezi ve yönelimi - Eklem hızları - Eklem confidence/visibility
değerleri

Koordinatların orijini, eksen yönleri, ayna davranışı, birimleri ve
normalizasyon aralığı açıkça dokümante edilmelidir.

### Discrete Motion Events

Gelecekte desteklenmesi beklenen örnekler: `JUMP`, `CROUCH`,
`MOVE_LEFT`, `MOVE_RIGHT`, `REACH_LEFT`, `REACH_RIGHT`, `HAND_RAISE`,
`HAND_OPEN`, `HAND_CLOSE`, `ARM_SWING`, `BODY_ROTATE`, `STEP_FORWARD`,
`STEP_BACKWARD`, `TARGET_TOUCH`.

Bunların tamamını v0.1'de geliştirme. Önce sürekli takip ve avatar
eşlemesini doğrula. Sonraki aşamalarda tek tek ekle.

Hareket tanıma tek karelik eşiklere dayanmamalıdır. Zamansal durum,
başlangıç/devam/bitiş, minimum süre, confidence ve debounce mantığı
kullanılmalıdır. Örneğin zıplama tek karede diz bükülmesiyle değil,
kalça ve ayak hareketlerinin zamansal örüntüsüyle tanınmalıdır.

## 5.4 Motion Output API

Motion Engine ile tüketicileri arasında kararlı sözleşme bulunmalıdır.
Avatar ve gelecekteki uygulamalar MediaPipe, kamera veya ham görüntüye
doğrudan bağımlı olmamalıdır.

Kavramsal örnek:

``` ts
interface NormalizedPoint {
  x: number;
  y: number;
  z?: number;
  confidence: number;
}

interface JointState {
  position: NormalizedPoint;
  velocity?: { x: number; y: number; z?: number };
  visibility?: number;
}

interface ContinuousMotionState {
  playerId: string;
  timestamp: number;
  trackingStatus: "initializing" | "tracking" | "lost" | "reacquiring";
  joints: Record<string, JointState>;
  bodyCenter: NormalizedPoint;
  bodyOrientation?: number;
}

interface MotionEvent {
  id: string;
  playerId: string;
  action: string;
  phase: "started" | "ongoing" | "ended";
  confidence: number;
  timestamp: number;
  position?: NormalizedPoint;
}
```

Bu şema nihai karar değildir. Gerçek model ve gereksinimler
incelendikten sonra TypeScript tipleri, enum'lar, versiyonlama ve hata
davranışları netleştirilmelidir.

API; vision sağlayıcısından bağımsız, tip güvenli, test edilebilir ve
çok oyunculu kullanıma `playerId` ile genişletilebilir olmalıdır. Zaman
ve koordinat semantiği açıkça tanımlanmalıdır.

## 5.5 Avatar Engine

Avatar Engine yalnızca Motion Output API'yi tüketmelidir. İlk karakter
çöp adam olabilir; görsel kalite değil hareket eşlemesinin doğruluğu
önemlidir.

İlk prototip: - Baş, gövde, omuz, dirsek, el, kalça, diz ve ayakları
çizer. - Gerçek beden hareketini karaktere aktarır. - Düşük güven veya
takip kaybını görünür biçimde gösterir. - Kamera/vision
implementasyonundan bağımsız çalışır.

İki davranış modu tasarımda düşünülmelidir: 1. **Mirror Mode:** Karakter
beden hareketlerini doğrudan taklit eder. 2. **Interactive Mode:**
Karakter hareketlerden etkilenir ama ileride fizik/uygulama kurallarına
göre davranabilir.

v0.1'de yalnızca Mirror Mode yeterlidir. Oyun fiziği geliştirme.

## 5.6 Debug & Telemetry

En azından şu değerleri ölç: - FPS ve frame interval - Vision processing
time - Motion Engine processing time - End-to-end latency tahmini -
P50/P95 süreleri - Dropped frames - Tracking confidence -
Lost/reacquiring süreleri - Kamera ve model durumu

Telemetri sınırsız veri biriktirmemeli ve performans ölçümünü bozacak
kadar maliyetli olmamalıdır.

# 6. İlk prototip arayüzü

Geliştirici/test amaçlı sade bir arayüz: 1. Kamera seçimi 2. Kamera
önizlemesi 3. İzin ve bağlantı durumu 4. İskelet takip görüntüsü 5. Çöp
adam avatarı 6. FPS ve gecikme 7. Takip güvenilirliği 8. Başlat/durdur
ve yeniden dene

Kamera kullanıldığı açıkça belirtilmelidir. Kamera kapatıldığında gerçek
akış durdurulmalıdır.

# 7. Teknoloji tercihleri

Repository denetimi tamamlanmadan yeni bağımlılık yükleme veya teknoloji
değiştirme.

Mevcut yapı uygun değilse şu seçenekleri gerekçeleriyle değerlendir: -
TypeScript - React - Vite - MediaPipe Tasks Vision veya eşdeğer
pose-estimation çözümü - Canvas veya PixiJS - Vitest - Playwright

Three.js, backend, veritabanı, kullanıcı hesabı, karmaşık state yönetimi
veya PWA altyapısını v0.1 için gerekmedikçe ekleme.

Seçim ölçütleri: - MacBook Air M4 üzerinde tarayıcı performansı - Safari
ve Chrome uyumluluğu - Dahili ve USB kamera desteği - Düşük gecikme -
Model yükleme/çalışma maliyeti - Lisans ve dağıtım koşulları - Bakım
kolaylığı

# 8. Mevcut Tracking Engine ile ilişki

Daha önce geliştirilmiş `tracking-engine`, fiziksel nesne takibi
içindir; insan bedenini takip eden Human Vision ile aynı sistem
değildir.

Bilinen katmanları: 1. Camera Layer 2. Recognition / Enrollment 3.
Hybrid Tracking 4. Re-identification & Profile Safety 5. Motion &
Coordinates 6. Public API, Debug & Telemetry

Multi-View Identity Profile yaklaşımıyla aynı nesnenin farklı
görünümleri tek `objectId` altında yönetilebilmektedir.

Bu motoru yeniden yazma. Kaynak kodu, API ve gerçek doğrulama durumunu
incele. Gelecekte Object Vision olarak entegre edilebilir. Human Vision
ve Object Vision ortak kamera kaynağını paylaşabilir; fakat iç
implementasyonları birbirine bağımlı olmamalıdır.

Önceden raporlanmış unit test ve production build başarıları gerçek
kamera kabul testi değildir. Gerçek cihaz/kamera/tarayıcı testleri
ayrıca yapılmalıdır.

# 9. Gizlilik ve çocuk güvenliği

-   Kamera görüntüleri varsayılan olarak cihaz dışına gönderilmemeli.
-   Beden landmark'ları varsayılan olarak yerel işlenmeli.
-   Bulut hesabı zorunlu olmamalı.
-   Kamera durumu görünür olmalı.
-   Kamera kapatıldığında stream track'leri durdurulmalı.
-   Gereksiz görüntü veya biyometrik veri saklanmamalı.
-   v0.1'de yüz tanıma veya kimlik belirleme geliştirilmemeli.
-   Güvenli hareket alanı ve çevre uyarıları ileride düşünülmeli.
-   Çocuğu tehlikeli, hızlı veya çarpışma riski taşıyan hareketlere
    yönlendiren mekanikler geliştirilmemeli.

Sistem bedeni takip eder; kişiyi tanımlamak zorunda değildir.

# 10. Geliştirme yöntemi

Her aşamada: 1. Hedefi ve kapsamı açıkla. 2. Etkilenecek modülleri
belirle. 3. Teknik kararı gerekçelendir. 4. Kritik davranışlar için
testleri tasarla. 5. Küçük ve odaklı değişiklikler yap. 6. Testleri
çalıştır. 7. Production build al. 8. Performans ve hata durumlarını
kontrol et. 9. Değişiklikleri ve kalan riskleri raporla. 10. Sonraki
büyük aşama için kullanıcı onayı bekle.

SOLID, DRY, KISS, separation of concerns, dependency inversion, açık
TypeScript tipleri, küçük modüller, test edilebilir saf fonksiyonlar ve
kontrollü kaynak yaşam döngüsü zorunludur.

UI bileşenleri iş mantığını taşımamalı; vision sağlayıcısı avatar veya
uygulama koduna sızmamalıdır. Hataları gizleme veya sahte veriyle
başarılı görünme.

# 11. Aşamalı yol haritası

## Phase 0 --- Repository & Environment Audit

Teslimatlar: - Repository haritası - Teknoloji ve bağımlılık listesi -
`tracking-engine` incelemesi - Çalışan/çalışmayan özellikler - Test ve
build durumu - Gerçek kamera doğrulama eksikleri - Önerilen v0.1
mimarisi - Riskler ve teknik kararlar

Bu aşamada kod değiştirme.

## Phase 1 --- Camera Input

Kabul ölçütleri: - Dahili ve USB kamera listelenir/açılır. - Kamera
değiştirilebilir. - İzin reddi anlaşılır biçimde ele alınır. - Bağlantı
kesilmesi yönetilir. - Kamera kapatılınca kaynaklar serbest bırakılır. -
Gereksiz çoklu stream oluşmaz.

## Phase 2 --- Live Human Pose Tracking

Kabul ölçütleri: - Pose modeli başlatılır. - Landmark'lar ve
confidence/visibility değerleri alınır. - İskelet çizilir. - Takip kaybı
ve yeniden edinim gösterilir. - FPS ve işleme süresi ölçülür.

## Phase 3 --- Motion Data Normalization

Kabul ölçütleri: - Koordinat sistemi tanımlıdır. - Normalizasyon test
edilmiştir. - Ayna davranışı tutarlıdır. - Geçersiz/düşük güvenli
noktalar yönetilir. - Zaman damgaları korunur. - Motion Output API'nin
ilk sürümü oluşur.

## Phase 4 --- Avatar Mirror

Kabul ölçütleri: - Baş, gövde, kol ve bacak hareketleri aktarılır. -
Sağ-sol yönleri tutarlıdır. - Aşırı titreme yoktur. - Görünür gecikme
kabul edilebilir düzeydedir. - Takip kaybında avatar kontrollü
davranır. - Avatar yalnızca Motion Output API kullanır.

## Phase 5 --- Motion Quality & Reliability

Kabul ölçütleri: - Jitter ve end-to-end latency ölçülür. - P50/P95
raporlanır. - Dropped frames ölçülür. - Uzun süreli çalışma testi
yapılır. - Kamera kaybı/yeniden edinim test edilir. - Safari ve Chrome
karşılaştırılır.

## Phase 6 --- Basic Motion Events

Sürekli takip ve avatar eşlemesi güvenilir olduktan sonra: 1. El
kaldırma 2. Sağa/sola uzanma 3. Gövde sağa/sola hareketi 4. Eğilme 5.
Zıplama

Her hareket için başlangıç/devam/bitiş, confidence, debounce ve zamansal
doğrulama tanımlanmalıdır.

## Phase 7 --- Future Extensibility

v0.1 dışında değerlendirilecekler: - Hand tracking - İki oyuncu - Stabil
player identity - Object Vision entegrasyonu - Harici fiziksel
nesneler - Uygulama/oyun entegrasyonları - 2D/3D avatar seçenekleri

# 12. Test stratejisi

## Unit tests

-   Koordinat normalizasyonu ve ayna dönüşümü
-   Filtreleme ve hız hesabı
-   Confidence eşikleri
-   Tracking state machine
-   Hareket debounce mantığı
-   Avatar koordinat eşlemesi

## Integration tests

-   Camera → Vision → Motion Engine akışı
-   Tracking loss/reacquisition
-   Kamera değiştirme
-   Kamera kapanışı ve kaynak temizliği
-   Motion Output API tüketimi

## Browser tests

-   Safari ve Chrome
-   Kamera izni
-   Dahili ve harici kamera
-   Kamera değişimi
-   Sayfa lifecycle

## Gerçek kamera kabul testleri

Sentetik testlerden ayrı raporlanmalıdır: 1. Sabit duruş 2. Kolları
kaldırıp indirme 3. Sağa/sola uzanma 4. Sağa/sola adım atma 5. Eğilme ve
doğrulma 6. Zıplama 7. Kadraj dışına çıkıp dönme 8. Kamera bağlantısını
kesip geri getirme 9. Dahili kameradan USB kameraya geçiş 10. Uzun
süreli takip

Sonuçlar cihaz, kamera, tarayıcı, ışık ve mesafe bilgileriyle
kaydedilmelidir. Test edilmemiş özellik doğrulanmış olarak
işaretlenmemelidir.

# 13. Performans hedefleri

Bunlar ölçülecek başlangıç hedefleridir; başarıldıkları
varsayılmamalıdır: - Uygun donanımda hedef 30 FPS veya üzeri. - Düşük ve
kararlı hareket gecikmesi. - Sınırsız frame queue oluşmaması. - Ana
thread'in uzun süre bloke olmaması. - Kamera kaynaklarının doğru
yönetilmesi. - P95 sürelerinin izlenmesi. - İşlenemeyen karelerin
kontrollü atlanması. - Uzun süreli bellek ve CPU testi.

Sorun olduğunda önce ölçüm yap; körlemesine optimizasyon veya gereksiz
karmaşıklık ekleme.

# 14. Antigravity çalışma kuralları

1.  Önce incele, sonra planla, onaydan sonra uygula.
2.  Mevcut kodu anlamadan yeniden yazma.
3.  Çalışan özellikleri koru.
4.  Kapsam dışı özellik ekleme.
5.  Oyun geliştirme.
6.  Aşamaları küçük ve doğrulanabilir tut.
7.  Kritik davranışlarda test öncelikli ilerle.
8.  Her değişiklikten sonra test ve build çalıştır.
9.  Sentetik test ile gerçek donanım testini ayır.
10. Performans iddialarını telemetriyle destekle.
11. Bilinmeyenleri ve riskleri saklama.
12. Kullanıcı onayı olmadan sonraki büyük aşamaya geçme.
13. Dosyaları gereksiz yere taşıma, silme veya yeniden adlandırma.
14. Önceki test raporlarını güncel test sonucu gibi sunma.
15. Bir kararı değiştirmek gerekiyorsa gerekçesini, etkisini ve
    alternatiflerini açıkla.

# 15. İlk görev: yalnızca Phase 0

Şimdi yalnızca Phase 0 denetimini gerçekleştir. Kod değiştirme.

Raporu şu başlıklarla hazırla: 1. Mevcut ortam: OS, runtime,
tarayıcılar, paket yöneticisi, geliştirme araçları. 2. Repository
yapısı: projeler, modüller, giriş noktaları. 3. Tracking Engine: mimari,
API, bağımlılıklar, testler, entegrasyon olasılığı. 4. Human Vision
seçimi: performans ve uyumluluk değerlendirmesi. 5. v0.1 mimarisi:
modüller, veri akışı, sorumluluklar. 6. Motion Output API taslağı: veri
tipleri ve koordinat semantiği. 7. Risk analizi: performans, tarayıcı,
kamera, ışık, kadraj, takip kaybı. 8. Test planı: unit, integration,
browser ve gerçek kamera. 9. Aşamalı uygulama planı ve kabul ölçütleri.
10. Açık kararlar ve kullanıcıdan beklenen onaylar.

Raporu sunduktan sonra v0.1 uygulamasına başlamadan önce onay bekle.

# 16. Nihai başarı tanımı

Bir kişinin kamera karşısına geçmesi ve ekrandaki basit çöp adamın beden
hareketlerini güvenilir, akıcı ve anlaşılır biçimde taklit etmesi.

Bu başarı elde edildiğinde aynı hareket altyapısı gelecekte oyunlar,
interaktif deneyimler, eğitim uygulamaları ve başka dijital kontrol
senaryolarında kullanılabilir.

**Önce bedenimizi bilgisayarın anlayacağı bir kumandaya dönüştürelim.
Diğer her şey bunun üzerine inşa edilebilir.**
