/* wisp-node.ino — turns an ESP32 board into Wisp's Wi-Fi motion sensor.
 *
 * It joins your Wi-Fi, pings your router 25 times a second, and for every reply
 * reads Channel State Information (CSI): how strongly each of 52 slices of the
 * radio channel arrived. People moving between router and board change that.
 *
 * One line per reply goes out over USB, and over Wi-Fi too if you set PC_IP:
 *     CSI,<sequence>,<milliseconds>,<rssi>,<52 x 3 hex digits, amplitude x 16>
 *
 * Arduino IDE: install "esp32 by Espressif Systems" (3.x) in Boards Manager,
 * pick your board ("ESP32 Dev Module" for the common 30/38-pin one), edit the
 * settings below, upload. Works on ESP32, S2, S3 and C3. Not C5/C6, whose CSI
 * settings differ, and not ESP8266, which has no CSI.
 */
#include <WiFi.h>
#include <WiFiUdp.h>
#include <esp_wifi.h>
#include <ping/ping_sock.h>
#include <math.h>

/* ---- your settings (never commit real ones) ---- */
const char *WIFI_NAME = "YOUR-WIFI-NAME";      // 2.4 GHz network
const char *WIFI_PASS = "YOUR-WIFI-PASSWORD";
const char *PC_IP     = "";                    // e.g. "192.168.1.20" to also send over Wi-Fi
const uint16_t PC_PORT = 5566;
/* ------------------------------------------------ */

#if defined(CONFIG_IDF_TARGET_ESP32C5) || defined(CONFIG_IDF_TARGET_ESP32C6)
#error "This sketch supports ESP32, ESP32-S2, ESP32-S3 and ESP32-C3."
#endif

static const int SUBCARRIERS = 52;
static const uint32_t PING_EVERY_MS = 40;

struct Frame {
  uint32_t ms;
  int8_t rssi;
  uint16_t amp[SUBCARRIERS];
};

static QueueHandle_t frames;
static uint8_t routerMac[6];
static volatile bool listening = false;
static esp_ping_handle_t ping = nullptr;
static WiFiUDP udp;
static IPAddress pc;
static bool sendUdp = false;
static uint32_t sequence = 0;

/* Runs inside the Wi-Fi task: copy what is needed and get out. */
static void onCsi(void *, wifi_csi_info_t *info) {
  if (!listening || !info || !info->buf || info->len < 128) return;
  if (memcmp(info->mac, routerMac, 6) != 0) return;  // only the router, only one path

  Frame f;
  f.ms = millis();
  f.rssi = info->rx_ctrl.rssi;
  // The legacy long training field comes first: 64 pairs of signed bytes for
  // subcarriers 0..31 then -32..-1. Carrying ones are -26..-1 and 1..26.
  for (int i = 0; i < SUBCARRIERS; i++) {
    int sc = i < 26 ? i - 26 : i - 25;
    int at = (sc < 0 ? sc + 64 : sc) * 2;
    float a = info->buf[at], b = info->buf[at + 1];
    f.amp[i] = (uint16_t)lroundf(sqrtf(a * a + b * b) * 16.0f);
  }
  xQueueSend(frames, &f, 0);  // if the queue is full, drop the frame
}

static void startCsi() {
  wifi_csi_config_t c = {};
  c.lltf_en = true;
  c.htltf_en = false;
  c.stbc_htltf2_en = false;
  c.ltf_merge_en = false;
  c.channel_filter_en = false;  // keep subcarriers independent
  ESP_ERROR_CHECK(esp_wifi_set_csi_config(&c));
  ESP_ERROR_CHECK(esp_wifi_set_csi_rx_cb(onCsi, nullptr));
  ESP_ERROR_CHECK(esp_wifi_set_csi(true));
}

static void stopPing() {
  if (!ping) return;
  esp_ping_stop(ping);
  esp_ping_delete_session(ping);
  ping = nullptr;
}

/* CSI only exists for packets that arrive, so ask the router for a steady stream. */
static void startPing() {
  stopPing();
  esp_ping_config_t c = ESP_PING_DEFAULT_CONFIG();
  c.count = ESP_PING_COUNT_INFINITE;
  c.interval_ms = PING_EVERY_MS;
  c.timeout_ms = 200;
  c.data_size = 1;
  ip_addr_t to = {};
  ipaddr_aton(WiFi.gatewayIP().toString().c_str(), &to);
  c.target_addr = to;
  esp_ping_callbacks_t none = {};
  if (esp_ping_new_session(&c, &none, &ping) == ESP_OK) esp_ping_start(ping);
}

static void connectWifi() {
  listening = false;
  stopPing();
  Serial.printf("# connecting to %s\n", WIFI_NAME);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_NAME, WIFI_PASS);
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(500);
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("# no Wi-Fi yet: check name, password, and that it is 2.4 GHz");
    WiFi.disconnect();
    return;  // loop() tries again
  }
  WiFi.setSleep(false);  // power saving would make packets arrive in bursts
  memcpy(routerMac, WiFi.BSSID(), 6);
  Serial.printf("# connected, %s, channel %d\n", WiFi.localIP().toString().c_str(), (int)WiFi.channel());
  startCsi();
  startPing();
  listening = true;
}

void setup() {
  Serial.begin(115200);
  delay(300);
  frames = xQueueCreate(16, sizeof(Frame));
  sendUdp = strlen(PC_IP) > 0 && pc.fromString(PC_IP);
  connectWifi();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    connectWifi();
    return;
  }
  Frame f;
  if (xQueueReceive(frames, &f, pdMS_TO_TICKS(200)) != pdTRUE) return;

  static uint32_t lastMs = 0;
  if (f.ms - lastMs < PING_EVERY_MS / 2) return;  // other router traffic: keep the rate even
  lastMs = f.ms;

  static char line[48 + SUBCARRIERS * 3];
  int n = snprintf(line, sizeof line, "CSI,%lu,%lu,%d,", (unsigned long)sequence++, (unsigned long)f.ms, f.rssi);
  for (int i = 0; i < SUBCARRIERS; i++) n += snprintf(line + n, sizeof line - n, "%03x", f.amp[i]);
  line[n++] = '\n';
  Serial.write((const uint8_t *)line, n);
  if (sendUdp) {
    udp.beginPacket(pc, PC_PORT);
    udp.write((const uint8_t *)line, n);
    udp.endPacket();
  }
}
