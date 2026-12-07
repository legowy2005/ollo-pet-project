// Shared model for the device layout. The JSON produced by toJson() is exactly
// what the firmware (app_config.cpp) reads.

export interface AppInfo {
  id: string;
  name: string;
  isFolder?: boolean;
}

// Fallback list for when no pet is connected. Once connected, the pet sends its own
// list (kApps in firmware menu_ui.cpp) and setCatalog() replaces this one.
export const APPS: AppInfo[] = [
  { id: "games", name: "Games", isFolder: true },
  { id: "hacking", name: "Hacking tools", isFolder: true },
  { id: "todo", name: "TO-DO" },
  { id: "settings", name: "Settings" },
  { id: "recorder", name: "Recorder" },
  { id: "clicker", name: "Clicker" },
  { id: "rocket", name: "Rocket" },
  { id: "pong", name: "Pong" },
  { id: "spoofer", name: "spoofer" },
  { id: "wall_sensor", name: "wall sensor" },
  { id: "laser_mic", name: "laser mic" },
];

export type FolderId = "games" | "hacking";
export type Place = "menu" | FolderId | "hidden";

export interface PetConfig {
  menu: string[];
  folders: Record<FolderId, string[]>;
}

export const MAX_ITEMS = 12; // same as CFG_MAX_ITEMS in the firmware

export const DEFAULT_CONFIG: PetConfig = {
  menu: ["games", "hacking", "todo", "settings", "recorder"],
  folders: {
    games: ["clicker", "rocket", "pong"],
    hacking: ["spoofer", "wall_sensor", "laser_mic"],
  },
};

let catalog: AppInfo[] = APPS;

export function setCatalog(apps: AppInfo[]): void {
  catalog = apps.length > 0 ? apps : APPS;
}

export function getCatalog(): AppInfo[] {
  return catalog;
}

export function nameOf(id: string): string {
  return catalog.find((a) => a.id === id)?.name ?? id;
}

export function placeOf(cfg: PetConfig, id: string): Place {
  if (cfg.menu.includes(id)) return "menu";
  if (cfg.folders.games.includes(id)) return "games";
  if (cfg.folders.hacking.includes(id)) return "hacking";
  return "hidden";
}

// Move an app to a place (appended at the end). Returns cfg unchanged if the
// move would leave the main menu empty or overfill a list.
export function placeApp(cfg: PetConfig, id: string, place: Place): PetConfig {
  const menu = cfg.menu.filter((x) => x !== id);
  const games = cfg.folders.games.filter((x) => x !== id);
  const hacking = cfg.folders.hacking.filter((x) => x !== id);
  if (place === "menu") menu.push(id);
  else if (place === "games") games.push(id);
  else if (place === "hacking") hacking.push(id);
  if (menu.length === 0) return cfg;
  if (menu.length > MAX_ITEMS || games.length > MAX_ITEMS || hacking.length > MAX_ITEMS) return cfg;
  return { menu, folders: { games, hacking } };
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const copy = list.slice();
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

// One line, ready to paste into the serial monitor (or send over BLE later)
export function toJson(cfg: PetConfig): string {
  return JSON.stringify(cfg);
}

const KEY = "ollo-pet-config";

function isStringList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

export function loadConfig(): PetConfig {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const c = JSON.parse(raw);
      if (isStringList(c?.menu) && c.menu.length > 0 && isStringList(c?.folders?.games) && isStringList(c?.folders?.hacking)) {
        return { menu: c.menu, folders: { games: c.folders.games, hacking: c.folders.hacking } };
      }
    }
  } catch {
    // ignore, fall back to defaults
  }
  return DEFAULT_CONFIG;
}

export function saveConfig(cfg: PetConfig): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(cfg));
  } catch {
    // storage unavailable, not critical
  }
}
