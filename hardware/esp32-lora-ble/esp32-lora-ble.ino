/*
 * StellarMesh ESP32 BLE GATT + LoRa / USB-Serial Bridge Firmware
 *
 * Bridges offline browsers (Web Bluetooth GATT) and LoRa radios (SX127x) to
 * `scripts/hardware-bridge.mjs` or Web Serial (`listenLoraSerialBridge`) using
 * SM1BIN:<base64> and SM1: newline-delimited frames with CRC16 & ring-buffer dedup.
 *
 * Required Arduino libraries:
 *   - ESP32 BLE Arduino (built into esp32 board package)
 *   - LoRa by Sandeep Mistry (optional, if #define ENABLE_LORA_RADIO 1)
 */

#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <mbedtls/base64.h>

// Uncomment to enable SX127x LoRa radio forwarding
// #define ENABLE_LORA_RADIO 1
#ifdef ENABLE_LORA_RADIO
#include <SPI.h>
#include <LoRa.h>
#define LORA_SS   18
#define LORA_RST  14
#define LORA_DIO0 26
#define LORA_FREQ 915E6
#endif

static const char* SERVICE_UUID = "7a1b0001-4e3a-4c9d-9f1a-000000000001";
static const char* CHAR_UUID    = "7a1b0002-4e3a-4c9d-9f1a-000000000001";

static const size_t DEDUP_RING_SIZE = 64;
static uint32_t seenRing[DEDUP_RING_SIZE];
static size_t seenCursor = 0;

static uint16_t crc16_ccitt(const uint8_t* data, size_t len) {
  uint16_t crc = 0xFFFF;
  for (size_t i = 0; i < len; i++) {
    crc ^= (uint16_t)data[i] << 8;
    for (int b = 0; b < 8; b++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
    }
  }
  return crc;
}

static bool markSeenIfNew(uint16_t txId, uint8_t index, uint8_t total) {
  uint32_t key = ((uint32_t)txId << 16) | ((uint32_t)index << 8) | (uint32_t)total;
  for (size_t i = 0; i < DEDUP_RING_SIZE; i++) {
    if (seenRing[i] == key) return false;
  }
  seenRing[seenCursor] = key;
  seenCursor = (seenCursor + 1) % DEDUP_RING_SIZE;
  return true;
}

static void emitBinaryFrame(const uint8_t* data, size_t len) {
  if (len < 11) return;
  if (data[0] != 0x53 || data[1] != 0x4D || data[2] != 0x01) return;

  uint16_t expectedCrc = crc16_ccitt(data, len - 2);
  uint16_t gotCrc = ((uint16_t)data[len - 2] << 8) | data[len - 1];
  if (expectedCrc != gotCrc) return;

  uint16_t txId = ((uint16_t)data[4] << 8) | data[5];
  if (!markSeenIfNew(txId, data[6], data[7])) return;

  char b64[512];
  size_t outLen = 0;
  if (mbedtls_base64_encode((unsigned char*)b64, sizeof(b64) - 1, &outLen, data, len) == 0) {
    b64[outLen] = '\0';
    Serial.print("SM1BIN:");
    Serial.println(b64);
  }

#ifdef ENABLE_LORA_RADIO
  LoRa.beginPacket();
  LoRa.write(data, len);
  LoRa.endPacket();
#endif
}

class MeshRxCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* pChar) override {
    String value = pChar->getValue();
    if (value.length() > 0) {
      emitBinaryFrame((const uint8_t*)value.c_str(), value.length());
    }
  }
};

void setup() {
  Serial.begin(115200);
  memset(seenRing, 0, sizeof(seenRing));

  BLEDevice::init("StellarMesh-Bridge");
  BLEServer* server = BLEDevice::createServer();
  BLEService* service = server->createService(SERVICE_UUID);
  BLECharacteristic* txChar = service->createCharacteristic(
    CHAR_UUID,
    BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR
  );
  txChar->setCallbacks(new MeshRxCallbacks());
  service->start();
  BLEDevice::getAdvertising()->addServiceUUID(SERVICE_UUID);
  BLEDevice::getAdvertising()->start();

#ifdef ENABLE_LORA_RADIO
  SPI.begin();
  LoRa.setPins(LORA_SS, LORA_RST, LORA_DIO0);
  LoRa.begin(LORA_FREQ);
#endif
}

void loop() {
#ifdef ENABLE_LORA_RADIO
  int packetSize = LoRa.parsePacket();
  if (packetSize > 0 && packetSize <= 255) {
    uint8_t buf[255];
    size_t idx = 0;
    while (LoRa.available() && idx < sizeof(buf)) {
      buf[idx++] = (uint8_t)LoRa.read();
    }
    emitBinaryFrame(buf, idx);
  }
#endif
  delay(10);
}
