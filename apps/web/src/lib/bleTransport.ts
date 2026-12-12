// Custom GATT Service & Characteristic UUIDs for StellarMesh BLE Relay
export const STELLARMESH_BLE_SERVICE_UUID = '7a1b0001-4e3a-4c9d-9f1a-000000000001';
export const STELLARMESH_BLE_TX_CHAR_UUID = '7a1b0002-4e3a-4c9d-9f1a-000000000001';

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

export async function sendFramesOverBle(
  frames: Uint8Array[],
  onProgress?: (index: number, total: number) => void
): Promise<void> {
  if (!isWebBluetoothSupported()) {
    throw new Error(
      'Web Bluetooth is not supported in this browser. Use Chrome/Edge on desktop/Android or use the Split-Screen BLE Simulator.'
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const nav = navigator as any;
  const device = await nav.bluetooth.requestDevice({
    filters: [{ services: [STELLARMESH_BLE_SERVICE_UUID] }],
    optionalServices: [STELLARMESH_BLE_SERVICE_UUID],
  });

  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(STELLARMESH_BLE_SERVICE_UUID);
  const characteristic = await service.getCharacteristic(STELLARMESH_BLE_TX_CHAR_UUID);

  for (let i = 0; i < frames.length; i++) {
    await characteristic.writeValue(frames[i]);
    onProgress?.(i + 1, frames.length);
  }

  device.gatt.disconnect();
}
