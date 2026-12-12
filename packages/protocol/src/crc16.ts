/**
 * CRC16-CCITT (polynomial 0x1021, initial value 0xFFFF)
 * Used for compact integrity verification of SMS chunks and BLE/LoRa frames.
 */
export function crc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc & 0xffff;
}

export function crc16Hex(data: Uint8Array): string {
  return crc16(data).toString(16).toUpperCase().padStart(4, '0');
}

export function crc16HexString(str: string): string {
  const bytes = new TextEncoder().encode(str);
  return crc16Hex(bytes);
}
