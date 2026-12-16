#include <ESP8266WiFi.h>
#include <PubSubClient.h>
#include <DHT.h>
#include <EEPROM.h>
#include <math.h>
#include <string.h>

/* ============================================================
 *  AWG (Atmospheric Water Generator) - Panel Tombol & Sensor Lingkungan
 *  Board: Wemos D1 Mini (ESP8266)
 *
 *  INTEGRASI TOPIK MQTT DENGAN ESP32 MASTER (main.ino):
 *    - BTN1 (D5) -> Kompresor / Produksi : "awg/cmd/kompresor"  & "relay/1/status"
 *    - BTN2 (D7) -> Pompa Out (Air Kran) : "awg/cmd/pompa_out"   & "relay/2/status"
 *    - BTN3 (D6) -> Mode Kuras Tangki    : "awg/cmd/kuras"       & "kuras/status"
 *    - DHT11 (D2) -> Suhu & Kelembaban   : "awg/sensor/temp", "awg/sensor/humidity"
 *    - MQ-135 (A0) -> Kualitas Udara     : "awg/sensor/air" & "awg/sensor/mq135/*"
 *
 *  KALIBRASI & PARAMETER MQ-135 VIA MQTT:
 *    Subscribe : "awg/cmd/mq135/#"
 *      - awg/cmd/mq135/cal              : "CAL" / "CAL_CO2" / "SHOW" / "CLEAR" / "RESET"
 *      - awg/cmd/mq135/ro               : set Ro manual (kOhm)
 *      - awg/cmd/mq135/vcc              : set VCC_SENSOR (V)
 *      - awg/cmd/mq135/rload            : set RLOAD (kOhm)
 *      - awg/cmd/mq135/divider          : set DIVIDER pembagi tegangan
 *      - awg/cmd/mq135/clean_air_factor : set CLEAN_AIR_FACTOR (default 3.6)
 *      - awg/cmd/mq135/adc_vref         : set ADC_VREF Wemos A0 (default 3.3 V)
 *      - awg/cmd/mq135/curve_a          : set koefisien a kurva CO2 (default 116.602068)
 *      - awg/cmd/mq135/curve_b          : set eksponen b kurva CO2 (default -2.769035)
 *      - awg/cmd/mq135/ref              : "HCHO,TVOC,PM25,PM10,CO,CO2" (atau "REF,...")
 *      - awg/cmd/mq135/ref/hcho         : set HCHO (mg/m3)
 *      - awg/cmd/mq135/ref/tvoc         : set TVOC (mg/m3)
 *      - awg/cmd/mq135/ref/pm25         : set PM2.5 (ug/m3)
 *      - awg/cmd/mq135/ref/pm10         : set PM10 (ug/m3)
 *      - awg/cmd/mq135/ref/co           : set CO (ppm)
 *      - awg/cmd/mq135/ref/co2          : set CO2 (ppm)
 *      - awg/cmd/mq135/clear_ref        : hapus data pembanding
 *      - awg/cmd/mq135/show             : kirim ulang seluruh parameter kalibrasi
 *      - awg/cmd/mq135/measure          : lakukan pengukuran langsung
 * ============================================================ */

/* ================= WIFI ================= */
const char* ssid     = "awg";
const char* password = "awg12345678";

/* ======== STATIC IP SETTING ======== */
IPAddress local_IP(192, 168, 0, 30);
IPAddress gateway(192, 168, 0, 1);
IPAddress subnet(255, 255, 255, 0);
IPAddress dns(8, 8, 8, 8);

/* ================= MQTT BROKER ================= */
const char* mqtt_server   = "192.168.0.101";
const int   mqtt_port     = 1883;
const char* mqtt_clientID = "Wemos_AWG_Tombol";

/* ================= TOPIK MQTT ================= */
// -- Perintah Kontrol ke ESP32 Master (main.ino) --
const char* TOPIC_CMD_KOMPRESOR  = "awg/cmd/kompresor";
const char* TOPIC_CMD_POMPA_OUT  = "awg/cmd/pompa_out";
const char* TOPIC_CMD_KURAS      = "awg/cmd/kuras";

// -- Topik Legacy (Kompatibilitas Sistem & Web) --
const char* TOPIC_LEGACY_RELAY1  = "relay/1/status";
const char* TOPIC_LEGACY_RELAY2  = "relay/2/status";
const char* TOPIC_LEGACY_KURAS   = "kuras/status";

// -- Topik Sensor Lingkungan DHT & MQ-135 (Utama + Legacy) --
const char* TOPIC_PUB_TEMP       = "awg/sensor/temp";
const char* TOPIC_PUB_HUM        = "awg/sensor/humidity";
const char* TOPIC_PUB_AIR        = "awg/sensor/air";

const char* TOPIC_LEGACY_TEMP    = "sensor/temp";
const char* TOPIC_LEGACY_HUM     = "sensor/humidity";
const char* TOPIC_LEGACY_AIR     = "sensor/air";

// -- Topik Data Sensor MQ-135 --
const char* TOPIC_MQ_ADC         = "awg/sensor/mq135/adc";
const char* TOPIC_MQ_VOLTAGE     = "awg/sensor/mq135/voltage";
const char* TOPIC_MQ_RS          = "awg/sensor/mq135/rs";
const char* TOPIC_MQ_RO          = "awg/sensor/mq135/ro";
const char* TOPIC_MQ_RATIO       = "awg/sensor/mq135/ratio";
const char* TOPIC_MQ_PPM         = "awg/sensor/mq135/ppm";
const char* TOPIC_MQ_JSON        = "awg/sensor/mq135/json";

// -- Topik Data Alat Pembanding (Referensi) --
const char* TOPIC_REF_AVAILABLE  = "awg/sensor/mq135/ref/available";
const char* TOPIC_REF_HCHO       = "awg/sensor/mq135/ref/hcho";
const char* TOPIC_REF_TVOC       = "awg/sensor/mq135/ref/tvoc";
const char* TOPIC_REF_PM25       = "awg/sensor/mq135/ref/pm25";
const char* TOPIC_REF_PM10       = "awg/sensor/mq135/ref/pm10";
const char* TOPIC_REF_CO         = "awg/sensor/mq135/ref/co";
const char* TOPIC_REF_CO2        = "awg/sensor/mq135/ref/co2";

// -- Topik Status & Parameter Kalibrasi MQ-135 --
const char* TOPIC_CAL_STATUS     = "awg/status/mq135/calibration";
const char* TOPIC_CAL_PROGRESS   = "awg/status/mq135/cal_progress";
const char* TOPIC_CAL_RO         = "awg/status/mq135/ro";
const char* TOPIC_CAL_VCC        = "awg/status/mq135/vcc";
const char* TOPIC_CAL_RLOAD      = "awg/status/mq135/rload";
const char* TOPIC_CAL_DIVIDER    = "awg/status/mq135/divider";
const char* TOPIC_CAL_FACTOR     = "awg/status/mq135/clean_air_factor";
const char* TOPIC_CAL_VREF       = "awg/status/mq135/adc_vref";
const char* TOPIC_CAL_CURVE_A    = "awg/status/mq135/curve_a";
const char* TOPIC_CAL_CURVE_B    = "awg/status/mq135/curve_b";

// -- Subscribe Perintah Kalibrasi & Referensi MQ-135 --
const char* TOPIC_SUB_MQ_ALL     = "awg/cmd/mq135/#";

/* ================= DEFINISI PIN ================= */
#define BTN1      D5  // Kompresor (R2 di master ESP32)
#define BTN2      D7  // Pompa Out (R3 di master ESP32)
#define BTN3      D6  // Mode Kuras (R1 di master ESP32)

#define DHTPIN    D2  // Sensor Suhu & Kelembaban DHT11
#define DHTTYPE   DHT11
#define MQ135_PIN A0  // Sensor Gas MQ-135 (Wemos D1 Mini A0: 0..1023 -> 0..3.3V)

/* ================= KONFIGURASI DEFAULT MQ-135 ================= */
const float DEFAULT_VCC_SENSOR       = 5.0f;
const float DEFAULT_RLOAD            = 10.0f;  // kOhm
const float DEFAULT_DIVIDER          = 1.5f;   // R atas 10k, bawah 20k
const float DEFAULT_CLEAN_AIR_FACTOR = 3.6f;
const float DEFAULT_ADC_VREF         = 3.3f;         // Tegangan referensi penuh A0 Wemos D1 Mini
const float DEFAULT_CURVE_A          = 116.6020682f; // Koefisien kurva CO2: ppm = a * (Rs/Ro)^b
const float DEFAULT_CURVE_B          = -2.769034857f;
const uint32_t EEPROM_MAGIC          = 0x4D513136;   // "MQ16"

struct MQ135Config {
  uint32_t magic;
  float ro;
  float vccSensor;
  float rLoad;
  float divider;
  float cleanAirFactor;
  float adcVref;
  float curveA;
  float curveB;
};

MQ135Config cfg;

WiFiClient espClient;
PubSubClient client(espClient);
DHT dht(DHTPIN, DHTTYPE);

// Status nilai terakhir tombol
int lastVal1 = -1;
int lastVal2 = -1;
int lastVal3 = -1;

// Debouncing tombol
unsigned long lastDebounceTime1 = 0;
unsigned long lastDebounceTime2 = 0;
unsigned long lastDebounceTime3 = 0;
const unsigned long DEBOUNCE_DELAY = 50; // ms

// Timer pengiriman sensor
unsigned long lastSensorMillis = 0;
const unsigned long sensorInterval = 5000; // Tiap 5 detik

// Timer reconnect MQTT non-blocking
unsigned long lastReconnectAttempt = 0;
const unsigned long RECONNECT_INTERVAL = 3000; // ms

// Variabel pengukuran MQ-135
int   lastAdc       = 0;
float sensorVoltage = 0.0f;
float Rs            = NAN;
float ratio         = NAN;
float estimatedPpm  = NAN;

// Data alat pembanding (-1 berarti belum tersedia)
float HCHO = -1.0f;
float TVOC = -1.0f;
float PM25 = -1.0f;
float PM10 = -1.0f;
float CO   = -1.0f;
float CO2  = -1.0f;
bool  referenceAvailable = false;

// State machine kalibrasi non-blocking
bool          isCalibrating       = false;
int           calSampleIndex      = 0;
const int     CAL_TOTAL_SAMPLES   = 100;
float         calTotalRs          = 0.0f;
int           calValidSamples     = 0;
unsigned long lastCalSampleMillis = 0;
const unsigned long CAL_SAMPLE_INTERVAL = 100; // 100 x 100ms = ~10 detik
String        calStateLabel       = "UNCALIBRATED";

/* ================= DEKLARASI FUNGSI ================= */
void publishCalibrationStatus();
void publishReferenceStatus();
void measureAndPublishAll();

/* ================= HELPER EEPROM ================= */
void setDefaultConfig() {
  cfg.magic          = EEPROM_MAGIC;
  cfg.ro             = 0.0f;
  cfg.vccSensor      = DEFAULT_VCC_SENSOR;
  cfg.rLoad          = DEFAULT_RLOAD;
  cfg.divider        = DEFAULT_DIVIDER;
  cfg.cleanAirFactor = DEFAULT_CLEAN_AIR_FACTOR;
  cfg.adcVref        = DEFAULT_ADC_VREF;
  cfg.curveA         = DEFAULT_CURVE_A;
  cfg.curveB         = DEFAULT_CURVE_B;
}

void saveConfig() {
  cfg.magic = EEPROM_MAGIC;
  EEPROM.put(0, cfg);
  EEPROM.commit();
}

void loadConfig() {
  EEPROM.begin(128);
  EEPROM.get(0, cfg);

  bool invalid = (cfg.magic != EEPROM_MAGIC) ||
                 isnan(cfg.ro) || cfg.ro < 0.0f ||
                 isnan(cfg.vccSensor) || cfg.vccSensor <= 0.1f ||
                 isnan(cfg.rLoad) || cfg.rLoad <= 0.01f ||
                 isnan(cfg.divider) || cfg.divider <= 0.01f ||
                 isnan(cfg.cleanAirFactor) || cfg.cleanAirFactor <= 0.01f ||
                 isnan(cfg.adcVref) || cfg.adcVref <= 0.1f ||
                 isnan(cfg.curveA) || cfg.curveA <= 0.01f ||
                 isnan(cfg.curveB) || cfg.curveB == 0.0f;

  if (invalid) {
    Serial.println(F("[EEPROM] Konfigurasi belum ada/tidak valid, memuat nilai default."));
    setDefaultConfig();
    saveConfig();
  }

  calStateLabel = (cfg.ro > 0.0f) ? "IDLE" : "UNCALIBRATED";
}

/* ================= FUNGSI BACA & HITUNG MQ-135 ================= */
float readVoltage(int& outAdc) {
  const int samples = 20;
  long total = 0;

  for (int i = 0; i < samples; i++) {
    total += analogRead(MQ135_PIN);
    delay(5);
    yield();
  }

  float avgAdc = (float)total / samples;
  outAdc = (int)roundf(avgAdc);

  // Wemos D1 Mini A0: 0..1023 memetakan 0..adcVref (default 3.3V)
  float adcVoltage = (avgAdc / 1023.0f) * cfg.adcVref;

  // Mengembalikan tegangan sebelum pembagi tegangan eksternal
  return adcVoltage * cfg.divider;
}

float calculateRs(float voltage) {
  if (isnan(voltage) || voltage <= 0.01f || voltage >= cfg.vccSensor) {
    return NAN;
  }
  return cfg.rLoad * ((cfg.vccSensor / voltage) - 1.0f);
}

float calculateEstimatedPpm(float rsRoRatio) {
  if (isnan(rsRoRatio) || rsRoRatio <= 0.01f) {
    return NAN;
  }
  // Kurva CO2 MQ-135: ppm = curveA * (Rs/Ro)^curveB
  float ppm = cfg.curveA * powf(rsRoRatio, cfg.curveB);
  if (!isfinite(ppm) || ppm < 0.0f) return NAN;
  return ppm;
}

/* ================= PUBLISH STATUS KALIBRASI & REFERENSI ================= */
void publishFloatOrNA(const char* topic, float value, uint8_t decimals, bool retained) {
  if (!client.connected()) return;
  char buf[24];
  if (isnan(value) || value < 0.0f) {
    strcpy(buf, "NA");
  } else {
    dtostrf(value, 1, decimals, buf);
  }
  client.publish(topic, buf, retained);
}

void publishCalibrationStatus() {
  if (!client.connected()) return;
  char buf[24];

  client.publish(TOPIC_CAL_STATUS, calStateLabel.c_str(), true);

  int progress = isCalibrating ? (calSampleIndex * 100) / CAL_TOTAL_SAMPLES : (calStateLabel == "DONE" ? 100 : 0);
  snprintf(buf, sizeof(buf), "%d", progress);
  client.publish(TOPIC_CAL_PROGRESS, buf, true);

  dtostrf(cfg.ro, 1, 3, buf);
  client.publish(TOPIC_CAL_RO, buf, true);
  client.publish(TOPIC_MQ_RO, buf, true);

  dtostrf(cfg.vccSensor, 1, 2, buf);
  client.publish(TOPIC_CAL_VCC, buf, true);

  dtostrf(cfg.rLoad, 1, 2, buf);
  client.publish(TOPIC_CAL_RLOAD, buf, true);

  dtostrf(cfg.divider, 1, 3, buf);
  client.publish(TOPIC_CAL_DIVIDER, buf, true);

  dtostrf(cfg.cleanAirFactor, 1, 3, buf);
  client.publish(TOPIC_CAL_FACTOR, buf, true);

  dtostrf(cfg.adcVref, 1, 3, buf);
  client.publish(TOPIC_CAL_VREF, buf, true);

  dtostrf(cfg.curveA, 1, 4, buf);
  client.publish(TOPIC_CAL_CURVE_A, buf, true);

  dtostrf(cfg.curveB, 1, 4, buf);
  client.publish(TOPIC_CAL_CURVE_B, buf, true);
}

void publishReferenceStatus() {
  if (!client.connected()) return;
  client.publish(TOPIC_REF_AVAILABLE, referenceAvailable ? "true" : "false", true);

  if (referenceAvailable) {
    publishFloatOrNA(TOPIC_REF_HCHO, HCHO, 3, true);
    publishFloatOrNA(TOPIC_REF_TVOC, TVOC, 3, true);
    publishFloatOrNA(TOPIC_REF_PM25, PM25, 2, true);
    publishFloatOrNA(TOPIC_REF_PM10, PM10, 2, true);
    publishFloatOrNA(TOPIC_REF_CO,   CO,   2, true);
    publishFloatOrNA(TOPIC_REF_CO2,  CO2,  2, true);
  } else {
    client.publish(TOPIC_REF_HCHO, "NA", true);
    client.publish(TOPIC_REF_TVOC, "NA", true);
    client.publish(TOPIC_REF_PM25, "NA", true);
    client.publish(TOPIC_REF_PM10, "NA", true);
    client.publish(TOPIC_REF_CO,   "NA", true);
    client.publish(TOPIC_REF_CO2,  "NA", true);
  }
}

/* ================= KALIBRASI Ro NON-BLOCKING ================= */
void startCalibration() {
  if (isCalibrating) {
    Serial.println(F("[CAL] Kalibrasi sedang berjalan..."));
    return;
  }

  Serial.println();
  Serial.println(F("KALIBRASI MQ-135 (NON-BLOCKING)"));
  Serial.println(F("Pastikan sensor berada di udara bersih. Mengambil 100 sampel..."));

  isCalibrating       = true;
  calSampleIndex      = 0;
  calTotalRs          = 0.0f;
  calValidSamples     = 0;
  lastCalSampleMillis = 0;
  calStateLabel       = "CALIBRATING";

  publishCalibrationStatus();
}

void processCalibrationStep(unsigned long now) {
  if (!isCalibrating) return;
  if (now - lastCalSampleMillis < CAL_SAMPLE_INTERVAL) return;
  lastCalSampleMillis = now;

  int sampleAdc = 0;
  float voltage = readVoltage(sampleAdc);
  float rsValue = calculateRs(voltage);

  if (!isnan(rsValue) && rsValue > 0.0f) {
    calTotalRs += rsValue;
    calValidSamples++;
  }

  calSampleIndex++;

  // Update progress tiap 10% agar tidak membanjiri broker MQTT
  if (calSampleIndex % 10 == 0 && client.connected()) {
    char pBuf[8];
    snprintf(pBuf, sizeof(pBuf), "%d", (calSampleIndex * 100) / CAL_TOTAL_SAMPLES);
    client.publish(TOPIC_CAL_PROGRESS, pBuf, true);
  }

  if (calSampleIndex >= CAL_TOTAL_SAMPLES) {
    isCalibrating = false;

    if (calValidSamples > 0) {
      float averageRs = calTotalRs / calValidSamples;
      cfg.ro = averageRs / cfg.cleanAirFactor;
      saveConfig();

      calStateLabel = "DONE";
      Serial.println(F("Kalibrasi berhasil!"));
      Serial.print(F("Nilai Ro: "));
      Serial.print(cfg.ro, 3);
      Serial.println(F(" kOhm"));
    } else {
      calStateLabel = "FAILED";
      Serial.println(F("Kalibrasi gagal. Periksa rangkaian!"));
    }

    publishCalibrationStatus();
    measureAndPublishAll();
  }
}

/* ================= KALIBRASI Ro LANGSUNG KE CO2 REFERENSI ================= */
void calibrateToReferenceCo2() {
  if (!referenceAvailable || CO2 <= 0.0f) {
    Serial.println(F("[CAL_CO2] Data CO2 referensi belum diisi (> 0)."));
    calStateLabel = "FAILED";
    publishCalibrationStatus();
    return;
  }

  int tmpAdc = 0;
  float voltage = readVoltage(tmpAdc);
  float rsNow = calculateRs(voltage);
  if (isnan(rsNow) || rsNow <= 0.0f || cfg.curveA <= 0.0f || cfg.curveB == 0.0f) {
    Serial.println(F("[CAL_CO2] Gagal membaca Rs atau parameter kurva tidak valid."));
    calStateLabel = "FAILED";
    publishCalibrationStatus();
    return;
  }

  float targetRatio = powf(CO2 / cfg.curveA, 1.0f / cfg.curveB);
  if (!isfinite(targetRatio) || targetRatio <= 0.01f) {
    Serial.println(F("[CAL_CO2] Hasil rasio target tidak valid."));
    calStateLabel = "FAILED";
    publishCalibrationStatus();
    return;
  }

  cfg.ro = rsNow / targetRatio;
  saveConfig();
  calStateLabel = "DONE";

  Serial.printf("[CAL_CO2] Ro dikalibrasi ke CO2=%.1f ppm -> Ro=%.3f kOhm\n", CO2, cfg.ro);
  publishCalibrationStatus();
  measureAndPublishAll();
}

/* ================= HANDLER PERINTAH SERIAL & REFERENSI ================= */
void clearReferenceData() {
  referenceAvailable = false;
  HCHO = TVOC = PM25 = PM10 = CO = CO2 = -1.0f;
  Serial.println(F("Data referensi dihapus."));
  publishReferenceStatus();
}

bool parseReferenceCsv(const String& rawInput) {
  String input = rawInput;
  input.trim();

  float values[6];
  int count = 0;

  char buffer[160];
  input.toCharArray(buffer, sizeof(buffer));

  char* token = strtok(buffer, ",");
  if (token != NULL && strcasecmp(token, "REF") == 0) {
    token = strtok(NULL, ",");
  }

  while (token != NULL && count < 6) {
    values[count++] = atof(token);
    token = strtok(NULL, ",");
  }

  if (count == 6) {
    HCHO = values[0];
    TVOC = values[1];
    PM25 = values[2];
    PM10 = values[3];
    CO   = values[4];
    CO2  = values[5];
    referenceAvailable = true;

    Serial.println(F("Data pembanding berhasil diterima!"));
    publishReferenceStatus();
    return true;
  }

  return false;
}

void receiveReference(String input) {
  input.trim();
  if (input.length() == 0) return;

  if (input.startsWith("REF,") || input.startsWith("ref,")) {
    if (!parseReferenceCsv(input)) {
      Serial.println(F("Format REF salah!"));
      Serial.println(F("REF,HCHO,TVOC,PM25,PM10,CO,CO2"));
    }
  } else if (input.equalsIgnoreCase("CAL")) {
    startCalibration();
  } else if (input.equalsIgnoreCase("CAL_CO2")) {
    calibrateToReferenceCo2();
  } else if (input.equalsIgnoreCase("SHOW")) {
    Serial.printf("Ro=%0.3f kOhm | VCC=%0.2f V | RLOAD=%0.2f kOhm | DIV=%0.3f | CAF=%0.3f | VREF=%0.3f V | A=%0.4f | B=%0.4f\n",
                  cfg.ro, cfg.vccSensor, cfg.rLoad, cfg.divider, cfg.cleanAirFactor, cfg.adcVref, cfg.curveA, cfg.curveB);
    publishCalibrationStatus();
    publishReferenceStatus();
  } else if (input.equalsIgnoreCase("CLEAR")) {
    clearReferenceData();
  } else if (input.equalsIgnoreCase("RESET")) {
    setDefaultConfig();
    saveConfig();
    calStateLabel = "UNCALIBRATED";
    Serial.println(F("[CAL] Parameter kalibrasi direset ke default."));
    publishCalibrationStatus();
  }
}

/* ================= MQTT CALLBACK ================= */
void mqttCallback(char* topic, byte* payload, unsigned int length) {
  String topicStr(topic);
  String msg;
  msg.reserve(length + 1);
  for (unsigned int i = 0; i < length; i++) {
    msg += (char)payload[i];
  }
  msg.trim();

  Serial.printf("[MQTT CMD] %s => %s\n", topicStr.c_str(), msg.c_str());

  if (topicStr == "awg/cmd/mq135/cal") {
    if (msg.equalsIgnoreCase("CAL") || msg.equalsIgnoreCase("START") || msg == "1") {
      startCalibration();
    } else if (msg.equalsIgnoreCase("CAL_CO2")) {
      calibrateToReferenceCo2();
    } else if (msg.equalsIgnoreCase("SHOW")) {
      publishCalibrationStatus();
      publishReferenceStatus();
    } else if (msg.equalsIgnoreCase("CLEAR")) {
      clearReferenceData();
    } else if (msg.equalsIgnoreCase("RESET")) {
      setDefaultConfig();
      saveConfig();
      calStateLabel = "UNCALIBRATED";
      publishCalibrationStatus();
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/ro") {
    float val = msg.toFloat();
    if (val >= 0.0f && isfinite(val)) {
      cfg.ro = val;
      saveConfig();
      calStateLabel = (cfg.ro > 0.0f) ? "DONE" : "UNCALIBRATED";
      publishCalibrationStatus();
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/vcc") {
    float val = msg.toFloat();
    if (val > 0.1f && isfinite(val)) {
      cfg.vccSensor = val;
      saveConfig();
      publishCalibrationStatus();
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/rload") {
    float val = msg.toFloat();
    if (val > 0.01f && isfinite(val)) {
      cfg.rLoad = val;
      saveConfig();
      publishCalibrationStatus();
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/divider") {
    float val = msg.toFloat();
    if (val > 0.01f && isfinite(val)) {
      cfg.divider = val;
      saveConfig();
      publishCalibrationStatus();
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/clean_air_factor") {
    float val = msg.toFloat();
    if (val > 0.01f && isfinite(val)) {
      cfg.cleanAirFactor = val;
      saveConfig();
      publishCalibrationStatus();
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/adc_vref") {
    float val = msg.toFloat();
    if (val > 0.1f && isfinite(val)) {
      cfg.adcVref = val;
      saveConfig();
      publishCalibrationStatus();
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/curve_a") {
    float val = msg.toFloat();
    if (val > 0.01f && isfinite(val)) {
      cfg.curveA = val;
      saveConfig();
      publishCalibrationStatus();
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/curve_b") {
    float val = msg.toFloat();
    if (val != 0.0f && isfinite(val)) {
      cfg.curveB = val;
      saveConfig();
      publishCalibrationStatus();
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/ref") {
    if (msg.equalsIgnoreCase("CLEAR")) {
      clearReferenceData();
    } else if (parseReferenceCsv(msg)) {
      measureAndPublishAll();
    }
  } else if (topicStr == "awg/cmd/mq135/ref/hcho") {
    HCHO = msg.toFloat();
    referenceAvailable = (HCHO >= 0 || TVOC >= 0 || PM25 >= 0 || PM10 >= 0 || CO >= 0 || CO2 >= 0);
    publishReferenceStatus();
    measureAndPublishAll();
  } else if (topicStr == "awg/cmd/mq135/ref/tvoc") {
    TVOC = msg.toFloat();
    referenceAvailable = (HCHO >= 0 || TVOC >= 0 || PM25 >= 0 || PM10 >= 0 || CO >= 0 || CO2 >= 0);
    publishReferenceStatus();
    measureAndPublishAll();
  } else if (topicStr == "awg/cmd/mq135/ref/pm25") {
    PM25 = msg.toFloat();
    referenceAvailable = (HCHO >= 0 || TVOC >= 0 || PM25 >= 0 || PM10 >= 0 || CO >= 0 || CO2 >= 0);
    publishReferenceStatus();
    measureAndPublishAll();
  } else if (topicStr == "awg/cmd/mq135/ref/pm10") {
    PM10 = msg.toFloat();
    referenceAvailable = (HCHO >= 0 || TVOC >= 0 || PM25 >= 0 || PM10 >= 0 || CO >= 0 || CO2 >= 0);
    publishReferenceStatus();
    measureAndPublishAll();
  } else if (topicStr == "awg/cmd/mq135/ref/co") {
    CO = msg.toFloat();
    referenceAvailable = (HCHO >= 0 || TVOC >= 0 || PM25 >= 0 || PM10 >= 0 || CO >= 0 || CO2 >= 0);
    publishReferenceStatus();
    measureAndPublishAll();
  } else if (topicStr == "awg/cmd/mq135/ref/co2") {
    CO2 = msg.toFloat();
    referenceAvailable = (HCHO >= 0 || TVOC >= 0 || PM25 >= 0 || PM10 >= 0 || CO >= 0 || CO2 >= 0);
    publishReferenceStatus();
    measureAndPublishAll();
  } else if (topicStr == "awg/cmd/mq135/clear_ref") {
    clearReferenceData();
    measureAndPublishAll();
  } else if (topicStr == "awg/cmd/mq135/show") {
    publishCalibrationStatus();
    publishReferenceStatus();
  } else if (topicStr == "awg/cmd/mq135/measure") {
    measureAndPublishAll();
  }
}

/* ================= CETAK SERIAL CSV ================= */
void printValue(float value, uint8_t decimals = 2) {
  if (value < 0.0f) {
    Serial.print(F("NA"));
  } else {
    Serial.print(value, decimals);
  }
}

void printHeader() {
  Serial.println();
  Serial.println(F(
    "Waktu(ms),ADC,Tegangan(V),Rs(kOhm),Ro(kOhm),"
    "Rs/Ro,PPM,HCHO(mg/m3),TVOC(mg/m3),"
    "PM2.5(ug/m3),PM10(ug/m3),CO(ppm),CO2(ppm)"
  ));
}

/* ================= BACA & PUBLISH SEMUA SENSOR ================= */
void formatJsonNumberOrNull(char* out, size_t outSize, float val, uint8_t decimals) {
  if (isnan(val) || val < 0.0f) {
    snprintf(out, outSize, "null");
  } else {
    dtostrf(val, 1, decimals, out);
  }
}

void measureAndPublishAll() {
  // 1. Baca DHT11
  float h = dht.readHumidity();
  float t = dht.readTemperature();

  // 2. Baca & Hitung MQ-135
  sensorVoltage = readVoltage(lastAdc);
  Rs = calculateRs(sensorVoltage);

  if (cfg.ro > 0.0f && !isnan(Rs)) {
    ratio = Rs / cfg.ro;
    estimatedPpm = calculateEstimatedPpm(ratio);
  } else {
    ratio = NAN;
    estimatedPpm = NAN;
  }

  // 3. Publish ke MQTT
  if (client.connected()) {
    char buf[24];

    // DHT11
    if (!isnan(t) && !isnan(h)) {
      char tempStr[12];
      char humStr[12];
      dtostrf(t, 1, 2, tempStr);
      dtostrf(h, 1, 2, humStr);

      client.publish(TOPIC_PUB_TEMP, tempStr, true);
      client.publish(TOPIC_PUB_HUM, humStr, true);
      client.publish(TOPIC_LEGACY_TEMP, tempStr, true);
      client.publish(TOPIC_LEGACY_HUM, humStr, true);
    }

    // Legacy topic awg/sensor/air & sensor/air (kompatibel dashboard utama)
    snprintf(buf, sizeof(buf), "%d", lastAdc);
    client.publish(TOPIC_PUB_AIR, buf, true);
    client.publish(TOPIC_LEGACY_AIR, buf, true);

    // Topik detail MQ-135
    client.publish(TOPIC_MQ_ADC, buf, true);

    dtostrf(sensorVoltage, 1, 3, buf);
    client.publish(TOPIC_MQ_VOLTAGE, buf, true);

    if (!isnan(Rs)) {
      dtostrf(Rs, 1, 3, buf);
      client.publish(TOPIC_MQ_RS, buf, true);
    } else {
      client.publish(TOPIC_MQ_RS, "NA", true);
    }

    dtostrf(cfg.ro, 1, 3, buf);
    client.publish(TOPIC_MQ_RO, buf, true);

    if (!isnan(ratio)) {
      dtostrf(ratio, 1, 3, buf);
      client.publish(TOPIC_MQ_RATIO, buf, true);
    } else {
      client.publish(TOPIC_MQ_RATIO, "NA", true);
    }

    if (!isnan(estimatedPpm)) {
      dtostrf(estimatedPpm, 1, 2, buf);
      client.publish(TOPIC_MQ_PPM, buf, true);
    } else {
      client.publish(TOPIC_MQ_PPM, "NA", true);
    }

    // Payload JSON gabungan untuk dashboard / recorder
    char rsStr[16], ratioStr[16], ppmStr[16];
    char hchoStr[16], tvocStr[16], pm25Str[16], pm10Str[16], coStr[16], co2Str[16];
    char voltStr[16], roStr[16], vccStr[16], rloadStr[16], divStr[16], cafStr[16], vrefStr[16], curveAStr[16], curveBStr[16];

    dtostrf(sensorVoltage, 1, 3, voltStr);
    dtostrf(cfg.ro, 1, 3, roStr);
    dtostrf(cfg.vccSensor, 1, 2, vccStr);
    dtostrf(cfg.rLoad, 1, 2, rloadStr);
    dtostrf(cfg.divider, 1, 3, divStr);
    dtostrf(cfg.cleanAirFactor, 1, 3, cafStr);
    dtostrf(cfg.adcVref, 1, 3, vrefStr);
    dtostrf(cfg.curveA, 1, 4, curveAStr);
    dtostrf(cfg.curveB, 1, 4, curveBStr);

    formatJsonNumberOrNull(rsStr, sizeof(rsStr), Rs, 3);
    formatJsonNumberOrNull(ratioStr, sizeof(ratioStr), ratio, 3);
    formatJsonNumberOrNull(ppmStr, sizeof(ppmStr), estimatedPpm, 2);

    formatJsonNumberOrNull(hchoStr, sizeof(hchoStr), referenceAvailable ? HCHO : -1.0f, 3);
    formatJsonNumberOrNull(tvocStr, sizeof(tvocStr), referenceAvailable ? TVOC : -1.0f, 3);
    formatJsonNumberOrNull(pm25Str, sizeof(pm25Str), referenceAvailable ? PM25 : -1.0f, 2);
    formatJsonNumberOrNull(pm10Str, sizeof(pm10Str), referenceAvailable ? PM10 : -1.0f, 2);
    formatJsonNumberOrNull(coStr,   sizeof(coStr),   referenceAvailable ? CO   : -1.0f, 2);
    formatJsonNumberOrNull(co2Str,  sizeof(co2Str),  referenceAvailable ? CO2  : -1.0f, 2);

    char jsonPayload[600];
    snprintf(
      jsonPayload,
      sizeof(jsonPayload),
      "{\"adc\":%d,\"voltage\":%s,\"rs\":%s,\"ro\":%s,\"ratio\":%s,\"ppm\":%s,"
      "\"vcc\":%s,\"rload\":%s,\"divider\":%s,\"clean_air_factor\":%s,\"adc_vref\":%s,"
      "\"curve_a\":%s,\"curve_b\":%s,\"calibrated\":%s,\"ref_available\":%s,"
      "\"hcho\":%s,\"tvoc\":%s,\"pm25\":%s,\"pm10\":%s,\"co\":%s,\"co2\":%s}",
      lastAdc, voltStr, rsStr, roStr, ratioStr, ppmStr,
      vccStr, rloadStr, divStr, cafStr, vrefStr,
      curveAStr, curveBStr,
      (cfg.ro > 0.0f) ? "true" : "false",
      referenceAvailable ? "true" : "false",
      hchoStr, tvocStr, pm25Str, pm10Str, coStr, co2Str
    );

    client.publish(TOPIC_MQ_JSON, jsonPayload, true);
  }

  // 4. Cetak ringkas ke Serial Monitor (CSV + DHT)
  Serial.print(millis());
  Serial.print(F(","));
  Serial.print(lastAdc);
  Serial.print(F(","));
  Serial.print(sensorVoltage, 3);
  Serial.print(F(","));

  if (!isnan(Rs)) Serial.print(Rs, 3); else Serial.print(F("NA"));
  Serial.print(F(","));

  Serial.print(cfg.ro, 3);
  Serial.print(F(","));

  if (!isnan(ratio)) Serial.print(ratio, 3); else Serial.print(F("NA"));
  Serial.print(F(","));

  if (!isnan(estimatedPpm)) Serial.print(estimatedPpm, 2); else Serial.print(F("NA"));
  Serial.print(F(","));

  if (referenceAvailable) {
    printValue(HCHO, 3); Serial.print(F(","));
    printValue(TVOC, 3); Serial.print(F(","));
    printValue(PM25, 2); Serial.print(F(","));
    printValue(PM10, 2); Serial.print(F(","));
    printValue(CO,   2); Serial.print(F(","));
    printValue(CO2,  2);
  } else {
    Serial.print(F("NA,NA,NA,NA,NA,NA"));
  }
  Serial.println();

  if (!isnan(t) && !isnan(h)) {
    Serial.printf("[DHT11] Suhu: %.2f C | Kelembaban: %.2f %%\n", t, h);
  } else {
    Serial.println(F("[SENSOR] Gagal membaca data dari DHT11!"));
  }
}

/* ================= SETUP WIFI ================= */
void setup_wifi() {
  Serial.print(F("[WIFI] Menghubungkan ke "));
  Serial.println(ssid);

  WiFi.mode(WIFI_STA);
  WiFi.config(local_IP, gateway, subnet, dns);
  WiFi.begin(ssid, password);

  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < 20) {
    delay(500);
    Serial.print(".");
    attempts++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\n[WIFI] Terhubung! IP: %s\n", WiFi.localIP().toString().c_str());
  } else {
    Serial.println(F("\n[WIFI] Belum terhubung. Percobaan ulang berjalan di background."));
  }
}

/* ================= MQTT RECONNECT (NON-BLOCKING) ================= */
bool reconnectMQTT() {
  if (WiFi.status() != WL_CONNECTED) return false;

  Serial.print(F("[MQTT] Menghubungkan ke broker..."));
  if (client.connect(mqtt_clientID)) {
    Serial.println(F(" OK!"));
    client.subscribe(TOPIC_SUB_MQ_ALL);
    Serial.printf("[MQTT] Subscribe: %s\n", TOPIC_SUB_MQ_ALL);

    publishCalibrationStatus();
    publishReferenceStatus();
    return true;
  } else {
    Serial.printf(" GAGAL (rc=%d). Coba lagi nanti.\n", client.state());
    return false;
  }
}

/* ================= SETUP ================= */
void setup() {
  Serial.begin(115200);
  delay(100);

  Serial.println(F("\n============================================================"));
  Serial.println(F("  AWG - Modul Tombol, DHT11 & MQ-135 (Wemos D1 Mini)"));
  Serial.println(F("  Kalibrasi & Pemantauan Kualitas Udara via MQTT"));
  Serial.println(F("============================================================"));

  pinMode(BTN1, INPUT_PULLUP);
  pinMode(BTN2, INPUT_PULLUP);
  pinMode(BTN3, INPUT_PULLUP);

  // Inisialisasi posisi awal saklar saat boot agar tidak memicu publish palsu
  lastVal1 = (digitalRead(BTN1) == LOW) ? 1 : 0;
  lastVal2 = (digitalRead(BTN2) == LOW) ? 1 : 0;
  lastVal3 = (digitalRead(BTN3) == LOW) ? 1 : 0;

  loadConfig();
  dht.begin();
  setup_wifi();

  client.setBufferSize(768);
  client.setServer(mqtt_server, mqtt_port);
  client.setCallback(mqttCallback);

  Serial.println(F("Perintah Serial:"));
  Serial.println(F("  CAL     = Kalibrasi Ro sensor di udara bersih"));
  Serial.println(F("  CAL_CO2 = Sesuaikan Ro ke nilai CO2 alat pembanding"));
  Serial.println(F("  SHOW    = Lihat nilai Ro & parameter kalibrasi"));
  Serial.println(F("  CLEAR   = Hapus data referensi"));
  Serial.println(F("  RESET   = Reset parameter kalibrasi ke default"));
  Serial.println(F("  REF,HCHO,TVOC,PM25,PM10,CO,CO2 = Input data alat pembanding"));

  if (cfg.ro <= 0.0f) {
    Serial.println(F("[MQ-135] Sensor belum dikalibrasi! Ketik CAL atau kirim MQTT awg/cmd/mq135/cal = CAL."));
  } else {
    Serial.print(F("[MQ-135] Ro tersimpan: "));
    Serial.print(cfg.ro, 3);
    Serial.println(F(" kOhm"));
  }

  printHeader();
}

/* ================= LOOP ================= */
void loop() {
  // Membaca perintah Serial Monitor
  if (Serial.available()) {
    String input = Serial.readStringUntil('\n');
    receiveReference(input);
  }

  // Reconnect WiFi & MQTT secara non-blocking
  if (WiFi.status() == WL_CONNECTED) {
    if (!client.connected()) {
      unsigned long now = millis();
      if (now - lastReconnectAttempt >= RECONNECT_INTERVAL) {
        lastReconnectAttempt = now;
        reconnectMQTT();
      }
    } else {
      client.loop();
    }
  }

  unsigned long currentMillis = millis();

  // Proses kalibrasi non-blocking jika sedang aktif
  processCalibrationStep(currentMillis);

  // ===== BACA STATUS TOMBOL (INPUT_PULLUP: LOW = 1/ON, HIGH = 0/OFF) =====
  int raw1 = (digitalRead(BTN1) == LOW) ? 1 : 0;
  int raw2 = (digitalRead(BTN2) == LOW) ? 1 : 0;
  int raw3 = (digitalRead(BTN3) == LOW) ? 1 : 0;

  // --- BTN 1: Kompresor ---
  if (raw1 != lastVal1 && (currentMillis - lastDebounceTime1 > DEBOUNCE_DELAY)) {
    lastDebounceTime1 = currentMillis;
    lastVal1 = raw1;
    const char* state = raw1 ? "ON" : "OFF";
    Serial.printf("[TOMBOL] BTN1 Kompresor -> %s\n", state);

    if (client.connected()) {
      client.publish(TOPIC_CMD_KOMPRESOR, state, false);
      client.publish(TOPIC_LEGACY_RELAY1, state, true);
    }
  }

  // --- BTN 2: Pompa Out (Air Kran) ---
  if (raw2 != lastVal2 && (currentMillis - lastDebounceTime2 > DEBOUNCE_DELAY)) {
    lastDebounceTime2 = currentMillis;
    lastVal2 = raw2;
    const char* state = raw2 ? "ON" : "OFF";
    Serial.printf("[TOMBOL] BTN2 Pompa Out -> %s\n", state);

    if (client.connected()) {
      client.publish(TOPIC_CMD_POMPA_OUT, state, false);
      client.publish(TOPIC_LEGACY_RELAY2, state, true);
    }
  }

  // --- BTN 3: Mode Kuras ---
  if (raw3 != lastVal3 && (currentMillis - lastDebounceTime3 > DEBOUNCE_DELAY)) {
    lastDebounceTime3 = currentMillis;
    lastVal3 = raw3;
    const char* state = raw3 ? "ON" : "OFF";
    Serial.printf("[TOMBOL] BTN3 Mode Kuras -> %s\n", state);

    if (client.connected()) {
      client.publish(TOPIC_CMD_KURAS, state, false);
      client.publish(TOPIC_LEGACY_KURAS, state, false);
    }
  }

  // ===== BACA & PUBLISH SENSOR DHT11 & MQ-135 TIAP 5 DETIK =====
  if (!isCalibrating && (currentMillis - lastSensorMillis >= sensorInterval)) {
    lastSensorMillis = currentMillis;
    measureAndPublishAll();
  }

  delay(20);
}
