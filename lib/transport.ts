export interface PaymentTransport {
  connect(): Promise<void>;
  send(payload: Uint8Array): Promise<void>;
  receive(): Promise<Uint8Array>;
  disconnect(): Promise<void>;
}

// A compatible BLE peripheral/companion must advertise this service and expose
// the two characteristics below. A browser page cannot advertise itself as a
// BLE peripheral, so this adapter is a real central/client implementation,
// not a claim of universal browser-to-browser BLE support.
export const OFFLINEPAY_BLE_SERVICE = "7b3e0001-7c4a-4f8a-9c2d-6a4f0b2d0001";
export const OFFLINEPAY_BLE_WRITE = "7b3e0002-7c4a-4f8a-9c2d-6a4f0b2d0001";
export const OFFLINEPAY_BLE_NOTIFY = "7b3e0003-7c4a-4f8a-9c2d-6a4f0b2d0001";

type BleCharacteristic = {
  writeValue(data: BufferSource): Promise<void>;
  startNotifications(): Promise<BleCharacteristic>;
  addEventListener(type: "characteristicvaluechanged", listener: (event: Event) => void): void;
  value?: DataView;
};
type BleServer = {
  getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<BleCharacteristic> }>;
};
type BleDevice = {
  name?: string;
  gatt?: { connect(): Promise<BleServer>; disconnect(): void; connected?: boolean };
};
type BluetoothNavigator = Navigator & {
  bluetooth?: { requestDevice(options: { filters: { services: string[] }[] }): Promise<BleDevice> };
};

export function isWebBluetoothAvailable(): boolean {
  return typeof navigator !== "undefined" && Boolean((navigator as BluetoothNavigator).bluetooth);
}

/** Connects to a BLE peripheral implementing the OfflinePay GATT contract. */
export class WebBluetoothTransport implements PaymentTransport {
  private device?: BleDevice;
  private writeCharacteristic?: BleCharacteristic;
  private notifyCharacteristic?: BleCharacteristic;
  private pending: Uint8Array[] = [];
  private waiters: ((value: Uint8Array) => void)[] = [];

  async connect(): Promise<void> {
    const bluetooth = (navigator as BluetoothNavigator).bluetooth;
    if (!bluetooth) throw new Error("Web Bluetooth is unavailable in this browser. Try a supported Chromium browser on HTTPS.");
    this.device = await bluetooth.requestDevice({ filters: [{ services: [OFFLINEPAY_BLE_SERVICE] }] });
    if (!this.device.gatt) throw new Error("This Bluetooth device does not expose a GATT server.");
    const server = await this.device.gatt.connect();
    const service = await server.getPrimaryService(OFFLINEPAY_BLE_SERVICE);
    this.writeCharacteristic = await service.getCharacteristic(OFFLINEPAY_BLE_WRITE);
    this.notifyCharacteristic = await service.getCharacteristic(OFFLINEPAY_BLE_NOTIFY);
    await this.notifyCharacteristic.startNotifications();
    this.notifyCharacteristic.addEventListener("characteristicvaluechanged", () => {
      const value = this.notifyCharacteristic?.value;
      if (!value) return;
      const bytes = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
      const waiter = this.waiters.shift();
      if (waiter) waiter(bytes); else this.pending.push(bytes);
    });
  }

  async send(payload: Uint8Array): Promise<void> {
    if (!this.writeCharacteristic) throw new Error("No BLE session is connected.");
    const packet = new Uint8Array(payload);
    await this.writeCharacteristic.writeValue(packet.buffer);
  }

  receive(): Promise<Uint8Array> {
    const queued = this.pending.shift();
    if (queued) return Promise.resolve(queued);
    if (!this.notifyCharacteristic) return Promise.reject(new Error("No BLE notification session is connected."));
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async disconnect(): Promise<void> {
    this.device?.gatt?.disconnect();
    this.device = undefined;
    this.writeCharacteristic = undefined;
    this.notifyCharacteristic = undefined;
    this.pending = [];
    this.waiters = [];
  }
}

/** Simulation only: no Bluetooth. It echoes the payload after a delay. */
export class DemoTransport implements PaymentTransport {
  private last = new Uint8Array();
  private wait = () => new Promise<void>((done) => setTimeout(done, 700));
  connect() { return this.wait(); }
  async send(payload: Uint8Array) { this.last = new Uint8Array(payload); await this.wait(); }
  async receive() { return this.last; }
  async disconnect() {}
}