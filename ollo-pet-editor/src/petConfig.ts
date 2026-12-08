// Shared model for the device layout. toJson() produces exactly what the firmware
// (app_config.cpp) reads, and the firmware sends the same shape back.

export interface AppInfo {
  id: string;
  name: string;
  isFolder?: boolean;
}

// An app installed from the editor. For now an app is a titled list of lines.
export interface CustomApp {
  id: string;
  name: string;
  items: string[];
}

export type Theme = "dark" | "light";
export type FolderId = "games" | "hacking";

export interface PetConfig {
  menu: string[];
  folders: Record<FolderId, string[]>;
  names: Record<string, string>; // renamed apps: id -> name
  custom: CustomApp[];
  theme: Theme;
}

// Limits, same as the firmware (app_config.h)
export const MAX_ITEMS = 12;
export const MAX_NAMES = 24;
export const MAX_CUSTOM = 6;
export const MAX_LINES = 10;
export const MAX_ID = 15;
export const MAX_NAME = 23;
export const MAX_LINE = 31;
export const MAX_JSON = 5800; // the device accepts 6000 bytes per message

// Used when no pet is connected. Once connected, the pet sends its own list (kApps in menu_ui.cpp).
export const BUILTINS: AppInfo[] = [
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

export const DEFAULT_CONFIG: PetConfig = {
  menu: ["games", "hacking", "todo", "settings", "recorder"],
  folders: {
    games: ["clicker", "rocket", "pong"],
    hacking: ["spoofer", "wall_sensor", "laser_mic"],
  },
  names: {},
  custom: [],
  theme: "dark",
};

// ---------- reading ----------

export function nameOf(cfg: PetConfig, builtins: AppInfo[], id: string): string {
  return cfg.names[id] ?? cfg.custom.find((c) => c.id === id)?.name ?? builtins.find((a) => a.id === id)?.name ?? id;
}

export function isFolder(builtins: AppInfo[], id: string): boolean {
  return !!builtins.find((a) => a.id === id)?.isFolder;
}

export function isInstalled(cfg: PetConfig, id: string): boolean {
  return cfg.menu.includes(id) || cfg.folders.games.includes(id) || cfg.folders.hacking.includes(id);
}

// Built-in apps that were deleted (not in any list any more)
export function removedApps(cfg: PetConfig, builtins: AppInfo[]): AppInfo[] {
  return builtins.filter((a) => !isInstalled(cfg, a.id));
}

// ---------- editing (each returns a new config, or null if the change is not allowed) ----------

export type ListPlace = "menu" | FolderId;

export function listOf(cfg: PetConfig, place: ListPlace): string[] {
  return place === "menu" ? cfg.menu : cfg.folders[place];
}

function withList(cfg: PetConfig, place: ListPlace, list: string[]): PetConfig {
  return place === "menu" ? { ...cfg, menu: list } : { ...cfg, folders: { ...cfg.folders, [place]: list } };
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const copy = list.slice();
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

export function reorder(cfg: PetConfig, place: ListPlace, id: string, to: number): PetConfig {
  const list = listOf(cfg, place);
  const from = list.indexOf(id);
  if (from < 0 || from === to) return cfg;
  return withList(cfg, place, moveItem(list, from, to));
}

export function renameApp(cfg: PetConfig, builtins: AppInfo[], id: string, raw: string): PetConfig | null {
  const name = raw.trim().slice(0, MAX_NAME);
  if (!name) return null;
  if (cfg.custom.some((c) => c.id === id)) {
    return { ...cfg, custom: cfg.custom.map((c) => (c.id === id ? { ...c, name } : c)) };
  }
  const names = { ...cfg.names };
  if (builtins.find((a) => a.id === id)?.name === name) delete names[id];
  else if (!(id in names) && Object.keys(names).length >= MAX_NAMES) return null;
  else names[id] = name;
  return { ...cfg, names };
}

// Delete an app. The main menu may never be left empty.
export function deleteApp(cfg: PetConfig, id: string): PetConfig | null {
  const menu = cfg.menu.filter((x) => x !== id);
  if (menu.length === 0) return null;
  const names = { ...cfg.names };
  delete names[id];
  return {
    ...cfg,
    menu,
    folders: {
      games: cfg.folders.games.filter((x) => x !== id),
      hacking: cfg.folders.hacking.filter((x) => x !== id),
    },
    names,
    custom: cfg.custom.filter((c) => c.id !== id),
  };
}

// Put a deleted built-in app back at the end of a list
export function restoreApp(cfg: PetConfig, id: string, place: ListPlace): PetConfig | null {
  if (listOf(cfg, place).length >= MAX_ITEMS) return null;
  return withList(cfg, place, [...listOf(cfg, place), id]);
}

export function addCustomApp(cfg: PetConfig, builtins: AppInfo[], app: CustomApp, place: ListPlace): PetConfig | string {
  if (cfg.custom.length >= MAX_CUSTOM) return `The pet has room for ${MAX_CUSTOM} installed apps. Delete one first.`;
  if (listOf(cfg, place).length >= MAX_ITEMS) return "That list is full.";
  const taken = new Set([...builtins.map((a) => a.id), ...cfg.custom.map((c) => c.id)]);
  let id = app.id;
  for (let n = 2; taken.has(id); n++) {
    const suffix = `_${n}`;
    id = app.id.slice(0, MAX_ID - suffix.length) + suffix;
  }
  const next = { ...cfg, custom: [...cfg.custom, { ...app, id }] };
  return withList(next, place, [...listOf(next, place), id]);
}

// ---------- JSON ----------

// One line, exactly what the firmware stores
export function toJson(cfg: PetConfig): string {
  const names: Record<string, string> = {};
  for (const k of Object.keys(cfg.names).sort()) names[k] = cfg.names[k]; // fixed order, so two layouts compare equal
  return JSON.stringify({ menu: cfg.menu, folders: cfg.folders, names, custom: cfg.custom, theme: cfg.theme });
}

function isStringList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

// Accepts the saved copy or the pet's reply; fills anything missing so old data still loads
export function parseConfig(c: any): PetConfig | null {
  if (!isStringList(c?.menu) || c.menu.length === 0) return null;
  if (!isStringList(c?.folders?.games) || !isStringList(c?.folders?.hacking)) return null;
  const names: Record<string, string> = {};
  if (c.names && typeof c.names === "object") {
    for (const [k, v] of Object.entries(c.names)) if (typeof v === "string") names[k] = v;
  }
  const custom: CustomApp[] = Array.isArray(c.custom)
    ? c.custom
        .filter((a: any) => typeof a?.id === "string" && typeof a?.name === "string")
        .map((a: any) => ({ id: a.id, name: a.name, items: isStringList(a.items) ? a.items : [] }))
    : [];
  return {
    menu: c.menu,
    folders: { games: c.folders.games, hacking: c.folders.hacking },
    names,
    custom,
    theme: c.theme === "light" ? "light" : "dark",
  };
}

const KEY = "ollo-pet-config";

export function loadConfig(): PetConfig {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const c = parseConfig(JSON.parse(raw));
      if (c) return c;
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
