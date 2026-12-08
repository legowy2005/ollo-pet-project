// Reads an app package that was dropped on the editor: a folder or a .zip with a manifest.json.
//
//   my-app/
//     manifest.json    { "name": "Shopping", "type": "list", "items": ["Milk", "Eggs"] }
//
// "id" is optional (made from the name). "type" is optional and only "list" exists so far.
import JSZip from "jszip";
import { MAX_ID, MAX_LINE, MAX_LINES, MAX_NAME } from "./petConfig";
import type { CustomApp } from "./petConfig";

function parseManifest(text: string): CustomApp {
  let m: any;
  try {
    m = JSON.parse(text);
  } catch {
    throw new Error("manifest.json is not valid JSON.");
  }
  if (typeof m?.name !== "string" || !m.name.trim()) throw new Error('manifest.json needs a "name".');
  const name = m.name.trim();
  if (name.length > MAX_NAME) throw new Error(`The name is longer than ${MAX_NAME} characters.`);
  if (m.type !== undefined && m.type !== "list") {
    throw new Error(`App type "${m.type}" is not supported yet. Use "list".`);
  }
  if (!Array.isArray(m.items) || m.items.length === 0 || !m.items.every((x: unknown) => typeof x === "string")) {
    throw new Error('manifest.json needs "items": a list of text lines.');
  }
  if (m.items.length > MAX_LINES) throw new Error(`An app can have at most ${MAX_LINES} lines.`);
  const long = m.items.findIndex((x: string) => x.length > MAX_LINE);
  if (long >= 0) throw new Error(`Line ${long + 1} is longer than ${MAX_LINE} characters.`);

  const rawId = typeof m.id === "string" && m.id ? m.id : name;
  const id = rawId.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, MAX_ID);
  if (!id) throw new Error("Could not make an id from that name. Add an \"id\" to manifest.json.");
  return { id, name, items: m.items };
}

// ---- zip ----
async function fromZip(file: Blob): Promise<CustomApp> {
  const zip = await JSZip.loadAsync(file);
  const hit = Object.keys(zip.files).find((p) => !p.startsWith("__MACOSX") && /^([^/]+\/)?manifest\.json$/.test(p));
  if (!hit) throw new Error("No manifest.json found in that zip.");
  return parseManifest(await zip.files[hit].async("string"));
}

// ---- dropped folder (FileSystemEntry API) ----
function readEntries(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const reader = dir.createReader();
    const all: FileSystemEntry[] = [];
    const next = () =>
      reader.readEntries((batch) => {
        if (batch.length === 0) resolve(all);
        else {
          all.push(...batch);
          next();
        }
      }, reject);
    next();
  });
}

function entryFile(e: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => e.file(resolve, reject));
}

async function fromDirectory(dir: FileSystemDirectoryEntry, depth = 0): Promise<CustomApp> {
  const entries = await readEntries(dir);
  const manifest = entries.find((e) => e.isFile && e.name === "manifest.json");
  if (manifest) return parseManifest(await (await entryFile(manifest as FileSystemFileEntry)).text());
  const dirs = entries.filter((e) => e.isDirectory);
  if (depth === 0 && dirs.length === 1) return fromDirectory(dirs[0] as FileSystemDirectoryEntry, 1); // folder inside a folder
  throw new Error("No manifest.json found in that folder.");
}

function isZip(f: File): boolean {
  return /\.(zip|ollo)$/i.test(f.name);
}

/** Something was dropped on the window */
export async function readDrop(dt: DataTransfer): Promise<CustomApp> {
  const item = dt.items?.[0];
  const entry = item?.webkitGetAsEntry?.();
  if (entry?.isDirectory) return fromDirectory(entry as FileSystemDirectoryEntry);
  const file = dt.files[0] ?? item?.getAsFile();
  if (!file) throw new Error("Nothing was dropped.");
  if (isZip(file)) return fromZip(file);
  if (file.name === "manifest.json") return parseManifest(await file.text());
  throw new Error("Drop an app folder or a .zip file.");
}

/** Files picked with the "Choose" buttons (folder pick gives every file inside) */
export async function readPicked(files: FileList): Promise<CustomApp> {
  const list = Array.from(files);
  if (list.length === 1 && isZip(list[0])) return fromZip(list[0]);
  const m = list.find((f) => /^([^/]+\/)?manifest\.json$/.test(f.webkitRelativePath || f.name));
  if (!m) throw new Error("No manifest.json found in that selection.");
  return parseManifest(await m.text());
}
