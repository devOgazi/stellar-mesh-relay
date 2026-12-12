export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

/**
 * Writes SM1 SMS/LoRa packets or binary frames to a USB-connected LoRa / Meshtastic
 * serial transceiver (115200 baud).
 */
export async function sendPacketsOverLoraSerial(
  packets: string[],
  onProgress?: (index: number, total: number) => void
): Promise<void> {
  if (!isWebSerialSupported()) {
    throw new Error(
      'Web Serial is not supported in this browser. Use Chrome/Edge on desktop or use the Split-Screen LoRa Simulator.'
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const nav = navigator as any;
  const port = await nav.serial.requestPort();
  await port.open({ baudRate: 115200 });

  const encoder = new TextEncoder();
  const writer = port.writable.getWriter();

  try {
    for (let i = 0; i < packets.length; i++) {
      await writer.write(encoder.encode(`${packets[i]}\n`));
      onProgress?.(i + 1, packets.length);
    }
  } finally {
    writer.releaseLock();
    await port.close();
  }
}
