// Bluetooth link to the OllO pet (talks to firmware ble_sync.cpp).
// Protocol: newline-terminated JSON lines. "GET" asks for the state, a config JSON applies it.
import { checkPermissions, connect, getAdapterState, startScan, stopScan } from "@mnlphlp/plugin-blec";
import type { BleConnection, BleDevice } from "@mnlphlp/plugin-blec";
import type { AppInfo, PetConfig } from "./petConfig";

const SERVICE = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
const RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e"; // we write here
const TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e"; // device notifies here

export interface DeviceState {
  config: PetConfig;
  apps: AppInfo[];
}

export interface PetDevice {
  name: string;
  address: string;
}

export async function scanForPets(onFound: (d: PetDevice[]) => void, ms = 5000): Promise<void> {
  if (!(await checkPermissions(true))) throw new Error("Bluetooth permission was denied.");
  if ((await getAdapterState()) === "Off") throw new Error("Bluetooth is turned off.");
  await startScan((devices: BleDevice[]) => {
    onFound(
      devices
        .filter((d) => d.services.some((s) => s.toLowerCase() === SERVICE) || d.name?.startsWith("OllO"))
        .map((d) => ({ name: d.name || "OllO-Pet", address: d.address })),
    );
  }, ms);
}

export async function stopScanning(): Promise<void> {
  try {
    await stopScan();
  } catch {
    // not scanning, fine
  }
}

function toState(msg: any): DeviceState {
  if (!msg?.ok) throw new Error(msg?.err ?? "Device refused the request.");
  return {
    config: { menu: msg.menu, folders: { games: msg.folders.games, hacking: msg.folders.hacking } },
    apps: (msg.apps ?? []).map((a: any) => ({ id: a.id, name: a.name, isFolder: !!a.folder })),
  };
}

export class PetLink {
  private conn: BleConnection | null = null;
  private buf: number[] = [];
  private waiter: { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private chunk = 20;
  private queue: Promise<unknown> = Promise.resolve();

  async open(address: string, onDisconnect: () => void): Promise<DeviceState> {
    await stopScanning();
    this.conn = await connect(address, () => {
      this.conn = null;
      this.fail(new Error("Disconnected."));
      onDisconnect();
    });
    try {
      const mtu = await this.conn.getMtu();
      this.chunk = Math.min(180, Math.max(20, mtu - 3));
    } catch {
      this.chunk = 20; // MTU unknown on this platform, 20 always works
    }
    await this.conn.subscribe(TX, SERVICE, (data) => this.onData(data));
    return this.pull();
  }

  async close(): Promise<void> {
    const c = this.conn;
    this.conn = null;
    this.fail(new Error("Disconnected."));
    if (c) await c.disconnect();
  }

  get connected(): boolean {
    return this.conn !== null;
  }

  /** Ask the device what it has. */
  pull(): Promise<DeviceState> {
    return this.request("GET").then(toState);
  }

  /** Send a layout. Resolves with what the device actually stored. */
  push(cfg: PetConfig): Promise<DeviceState> {
    return this.request(JSON.stringify({ menu: cfg.menu, folders: cfg.folders })).then(toState);
  }

  // ---- internals ----
  private onData(data: number[]) {
    for (const b of data) {
      if (b === 10) {
        const text = new TextDecoder().decode(new Uint8Array(this.buf));
        this.buf = [];
        const w = this.waiter;
        if (!w) continue;
        try {
          const msg = JSON.parse(text);
          clearTimeout(w.timer);
          this.waiter = null;
          w.resolve(msg);
        } catch {
          // a notification got lost or mangled: let the timeout report it
        }
      } else {
        this.buf.push(b);
      }
    }
  }

  private fail(e: Error) {
    const w = this.waiter;
    this.waiter = null;
    this.buf = [];
    if (w) {
      clearTimeout(w.timer);
      w.reject(e);
    }
  }

  // one request at a time
  private request(line: string): Promise<any> {
    const run = () => this.doRequest(line);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async doRequest(line: string): Promise<any> {
    const conn = this.conn;
    if (!conn) throw new Error("Not connected.");
    this.buf = [];
    const reply = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new Error("The pet did not answer in time."));
      }, 5000);
      this.waiter = { resolve, reject, timer };
    });
    const bytes = Array.from(new TextEncoder().encode(line + "\n"));
    try {
      for (let i = 0; i < bytes.length; i += this.chunk) {
        await conn.send(RX, bytes.slice(i, i + this.chunk), "withResponse", SERVICE);
      }
    } catch (e) {
      this.fail(e instanceof Error ? e : new Error(String(e)));
    }
    return reply;
  }
}
