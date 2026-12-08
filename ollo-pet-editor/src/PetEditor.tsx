import { useEffect, useRef, useState } from "react";
import type { CSSProperties, DragEvent, KeyboardEvent, MouseEvent as RMouseEvent, PointerEvent as RPointerEvent, WheelEvent } from "react";
import "./PetEditor.css";
import {
  BUILTINS, DEFAULT_CONFIG, MAX_JSON, MAX_NAME, addCustomApp, deleteApp, isFolder, listOf, loadConfig, nameOf, removedApps,
  renameApp, reorder, restoreApp, saveConfig, toJson,
} from "./petConfig";
import type { AppInfo, CustomApp, FolderId, ListPlace, PetConfig, Theme } from "./petConfig";
import { PetLink, scanForPets, stopScanning } from "./bleLink";
import type { DeviceState, PetDevice } from "./bleLink";
import { readDrop, readPicked } from "./appPackage";

// ---- same numbers as the firmware (menu_ui.cpp) so the preview matches the device ----
const W = 320;
const H = 172;
const SCALE = 2.5; // preview is drawn bigger than the real screen
const CX = 345; // centre of the wheel (just off the right edge)
const CY = 86;
const R_IN = 84; // radius the text ends touch
const STEP = 22; // degrees between two items
const LBL_W = 210;
const LBL_H = 36;
const PER_PAGE = 3;
const SLOT_X0 = 16;
const SLOT_W = 100;

const PALETTE: Record<Theme, { bg: string; fg: string; dim: string; box: string }> = {
  dark: { bg: "#000000", fg: "#ffffff", dim: "#8a8a8a", box: "#1e1e1e" },
  light: { bg: "#f2f2f2", fg: "#111111", dim: "#7a7a7a", box: "#dadada" },
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pad2 = (n: number) => String(n).padStart(2, "0");
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function mix(a: string, b: string, t: number): string {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const A = rgb(a);
  const B = rgb(b);
  return `rgb(${A.map((v, i) => Math.round(v * t + B[i] * (1 - t))).join(",")})`;
}

// where an item sits on the wheel; k = distance from the selected item (in items)
function fan(k: number) {
  const th = (k * STEP * Math.PI) / 180;
  const px = CX - R_IN * Math.cos(th);
  const py = CY + R_IN * Math.sin(th);
  return { px, py, deg: -k * STEP };
}

type View =
  | { k: "menu" }
  | { k: "folder"; id: FolderId }
  | { k: "settings" }
  | { k: "clock" }
  | { k: "themes" }
  | { k: "custom"; id: string };

interface DragInfo {
  id: string;
  offset: number; // where inside the item the pointer grabbed it
  start: number; // pointer start (px) to tell a click from a drag
  moved: boolean;
  index: number; // index the item ends up at
}

interface CtxItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
  sep?: boolean;
}

export default function PetEditor() {
  const [cfg, setCfg] = useState<PetConfig>(loadConfig);
  const [builtins, setBuiltins] = useState<AppInfo[]>(BUILTINS);
  const [stack, setStack] = useState<View[]>([{ k: "menu" }]);
  const [sel, setSel] = useState(0);
  const [fsel, setFsel] = useState(0);
  const [drag, setDrag] = useState<{ id: string; pos: number } | null>(null);
  const [note, setNote] = useState("");
  const [now, setNow] = useState(new Date());
  const [clockOff, setClockOff] = useState(0); // ms the clock was moved from the computer's time
  const [edit, setEdit] = useState<{ h: number; m: number } | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; items: CtxItem[] } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; onYes: () => void } | null>(null);
  const [installing, setInstalling] = useState<ListPlace | null>(null);
  const [installErr, setInstallErr] = useState("");
  const [over, setOver] = useState(false);

  const screenRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragInfo | null>(null);
  const cfgRef = useRef(cfg);
  const buildRef = useRef(builtins);
  cfgRef.current = cfg;
  buildRef.current = builtins;
  const zipInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);

  // ---- Bluetooth ----
  const linkRef = useRef<PetLink | null>(null);
  const [conn, setConn] = useState<"off" | "scanning" | "connecting" | "on">("off");
  const [found, setFound] = useState<PetDevice[]>([]);
  const [busy, setBusy] = useState(false);
  const [deviceJson, setDeviceJson] = useState<string | null>(null); // what the pet has right now

  useEffect(() => {
    saveConfig(cfg);
  }, [cfg]);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 10000);
    return () => clearInterval(t);
  }, []);

  // dropping a file on the window must never navigate away from the app
  useEffect(() => {
    const stop = (e: globalThis.DragEvent) => e.preventDefault();
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, []);

  // close the right-click menu
  useEffect(() => {
    if (!ctx) return;
    const close = (e: Event) => {
      if ("key" in e && (e as { key: string }).key !== "Escape") return;
      if (e.target instanceof Element && e.target.closest(".pet-ctx")) return;
      setCtx(null);
    };
    const closeAlways = () => setCtx(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close as EventListener);
    window.addEventListener("blur", closeAlways);
    window.addEventListener("resize", closeAlways);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close as EventListener);
      window.removeEventListener("blur", closeAlways);
      window.removeEventListener("resize", closeAlways);
    };
  }, [ctx]);

  // ---- derived, always-valid values ----
  const shown = new Date(now.getTime() + clockOff);
  const pal = PALETTE[cfg.theme];
  const json = toJson(cfg);
  const menuLen = cfg.menu.length;
  const selS = clamp(sel, 0, Math.max(0, menuLen - 1));
  let view = stack[stack.length - 1];
  if (view.k === "folder" && !cfg.menu.includes(view.id)) view = { k: "menu" };
  if (view.k === "custom" && !cfg.custom.some((c) => c.id === (view as { id: string }).id)) view = { k: "menu" };
  const openFolder: FolderId | null = view.k === "folder" ? view.id : null;
  const list = openFolder ? cfg.folders[openFolder] : [];
  const fselS = clamp(fsel, 0, Math.max(0, list.length - 1));
  const page = Math.floor(fselS / PER_PAGE);
  const place: ListPlace | null = view.k === "menu" ? "menu" : view.k === "folder" ? view.id : null;
  const name = (id: string) => nameOf(cfg, builtins, id);

  function go(v: View) {
    setStack((s) => [...s, v]);
  }
  function back() {
    setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
    setEdit(null);
  }

  function toScreen(clientX: number, clientY: number) {
    const r = screenRef.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    const s = r.width / W;
    return { x: (clientX - r.left) / s, y: (clientY - r.top) / s };
  }

  function openItem(id: string) {
    setNote("");
    if (isFolder(builtins, id)) {
      go({ k: "folder", id: id as FolderId });
      setFsel(0);
    } else if (id === "settings") go({ k: "settings" });
    else if (cfg.custom.some((c) => c.id === id)) go({ k: "custom", id });
    else setNote(`${name(id)} has no preview here, it runs on the device.`);
  }

  // ---------- main menu: drag labels up/down along the wheel ----------
  function menuDown(e: RPointerEvent<HTMLSpanElement>, id: string, i: number) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toScreen(e.clientX, e.clientY);
    dragRef.current = { id, offset: p.y - fan(i - selS).py, start: e.clientY, moved: false, index: i };
  }

  function menuMove(e: RPointerEvent<HTMLSpanElement>) {
    const d = dragRef.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientY - d.start) < 4) return;
    d.moved = true;
    const y = toScreen(e.clientX, e.clientY).y - d.offset;
    const k = (Math.asin(clamp((y - CY) / R_IN, -0.999, 0.999)) * 180) / Math.PI / STEP; // back from the wheel to "items"
    setDrag({ id: d.id, pos: k });
    const target = clamp(Math.round(selS + k), 0, menuLen - 1);
    d.index = target;
    setCfg((c) => reorder(c, "menu", d.id, target));
  }

  function menuUp(i: number) {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!d) return;
    if (d.moved) {
      setSel(d.index);
      return;
    }
    if (i === selS) openItem(d.id);
    else setSel(i);
  }

  // ---------- sub-menu: drag icons left/right ----------
  function folderDown(e: RPointerEvent<HTMLDivElement>, id: string, i: number) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toScreen(e.clientX, e.clientY);
    dragRef.current = { id, offset: p.x - (SLOT_X0 + (i - page * PER_PAGE) * SLOT_W), start: e.clientX, moved: false, index: i };
  }

  function folderMove(e: RPointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    const f = openFolder;
    if (!d || !f) return;
    if (!d.moved && Math.abs(e.clientX - d.start) < 4) return;
    d.moved = true;
    const x = toScreen(e.clientX, e.clientY).x - d.offset;
    setDrag({ id: d.id, pos: x });
    const slot = clamp(Math.round((x - SLOT_X0) / SLOT_W), 0, PER_PAGE - 1);
    const target = Math.min(page * PER_PAGE + slot, list.length - 1);
    d.index = target;
    setCfg((c) => reorder(c, f, d.id, target));
  }

  function folderUp(i: number, id: string) {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!d) return;
    if (d.moved) setFsel(d.index);
    else if (i === fselS) openItem(id);
    else setFsel(i);
  }

  // ---------- keyboard + wheel (like the device) ----------
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape" || e.key === "Backspace") {
      back();
      return;
    }
    if (view.k === "folder") {
      if (e.key === "ArrowRight") setFsel(clamp(fselS + 1, 0, list.length - 1));
      else if (e.key === "ArrowLeft") setFsel(clamp(fselS - 1, 0, list.length - 1));
      else if (e.key === "Enter" && list[fselS]) openItem(list[fselS]);
    } else if (view.k === "menu") {
      if (e.key === "ArrowDown") setSel(clamp(selS + 1, 0, menuLen - 1));
      else if (e.key === "ArrowUp") setSel(clamp(selS - 1, 0, menuLen - 1));
      else if (e.key === "Enter") openItem(cfg.menu[selS]);
    }
  }

  function onWheel(e: WheelEvent<HTMLDivElement>) {
    if (view.k !== "menu") return;
    setSel(clamp(selS + (e.deltaY > 0 ? 1 : -1), 0, menuLen - 1));
  }

  // ---------- right-click menu ----------
  function onContextMenu(e: RMouseEvent<HTMLDivElement>) {
    e.preventDefault();
    if (!place) return; // only the main menu and the sub-menus have one
    const el = (e.target as HTMLElement).closest("[data-app]") as HTMLElement | null;
    const id = el?.dataset.app;
    let items: CtxItem[];
    if (id) {
      const idx = listOf(cfg, place).indexOf(id);
      if (place === "menu") setSel(idx);
      else setFsel(idx);
      items = [
        { label: "Open", onClick: () => openItem(id) },
        { label: "Rename", onClick: () => setRenaming({ id, value: name(id) }) },
        { label: "Delete", danger: true, sep: true, onClick: () => askDelete(id) },
      ];
    } else {
      items = [{ label: "Add new app…", onClick: () => { setInstallErr(""); setInstalling(place); } }];
      const gone = removedApps(cfg, builtins).filter((a) => place === "menu" || !a.isFolder);
      gone.slice(0, 8).forEach((a, n) =>
        items.push({
          label: `Restore ${a.name}`,
          sep: n === 0,
          onClick: () => {
            const next = restoreApp(cfgRef.current, a.id, place);
            if (next) setCfg(next);
            else setNote("That list is full.");
          },
        }),
      );
    }
    setCtx({ x: Math.min(e.clientX, window.innerWidth - 190), y: Math.min(e.clientY, window.innerHeight - 40 - items.length * 34), items });
  }

  function askDelete(id: string) {
    const isCustom = cfgRef.current.custom.some((c) => c.id === id);
    const doIt = () => {
      const next = deleteApp(cfgRef.current, id);
      if (!next) {
        setNote("The main menu can't be empty.");
        return;
      }
      setCfg(next);
      setNote(isCustom ? `Deleted ${name(id)}.` : `Deleted ${name(id)}. Right-click an empty spot to restore it.`);
    };
    if (isCustom) setConfirm({ text: `Delete "${name(id)}"? An installed app can't be restored, only installed again.`, onYes: doIt });
    else doIt();
  }

  function saveRename() {
    if (!renaming) return;
    const next = renameApp(cfg, builtins, renaming.id, renaming.value);
    if (next) setCfg(next);
    setRenaming(null);
  }

  // ---------- installing an app (drop a folder or a .zip) ----------
  function finishInstall(app: CustomApp, into: ListPlace) {
    const next = addCustomApp(cfgRef.current, buildRef.current, app, into);
    if (typeof next === "string") {
      setInstallErr(next);
      setNote(next);
      return;
    }
    setCfg(next);
    setInstalling(null);
    setNote(`Installed "${app.name}". Press UPDATE to send it to your pet.`);
  }

  async function installFrom(read: () => Promise<CustomApp>, into: ListPlace) {
    try {
      finishInstall(await read(), into);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setInstallErr(msg);
      setNote(msg);
    }
  }

  function onDrop(e: DragEvent<HTMLElement>, into: ListPlace | null) {
    e.preventDefault();
    setOver(false);
    if (!into) {
      setNote("Go to the main menu or a sub-menu first, then drop the app.");
      return;
    }
    installFrom(() => readDrop(e.dataTransfer), into);
  }

  // ---------- Bluetooth actions ----------
  function adopt(state: DeviceState) {
    setBuiltins(state.builtins.length > 0 ? state.builtins : BUILTINS);
    setCfg(state.config);
    setDeviceJson(toJson(state.config));
    setSel(0);
    setFsel(0);
    setStack([{ k: "menu" }]);
  }

  async function scan() {
    setNote("");
    setFound([]);
    setConn("scanning");
    try {
      await scanForPets((d) => setFound(d), 5000);
      setTimeout(() => setConn((c) => (c === "scanning" ? "off" : c)), 5200);
    } catch (e) {
      setConn("off");
      setNote(`Could not scan: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function connectTo(d: PetDevice) {
    setConn("connecting");
    await stopScanning();
    const link = new PetLink();
    try {
      const state = await link.open(d.address, () => {
        linkRef.current = null;
        setConn("off");
        setDeviceJson(null);
        setNote("Disconnected from the pet.");
      });
      linkRef.current = link;
      adopt(state); // the pet is the source of truth
      setClockOff(0);
      setConn("on");
      setFound([]);
      setNote(`Connected to ${d.name}. Showing what is on the device.`);
    } catch (e) {
      await link.close().catch(() => undefined);
      setConn("off");
      setNote(`Could not connect: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function disconnectPet() {
    await linkRef.current?.close().catch(() => undefined);
    linkRef.current = null;
    setConn("off");
    setDeviceJson(null);
  }

  async function refreshFromPet() {
    if (!linkRef.current) return;
    setBusy(true);
    try {
      adopt(await linkRef.current.pull());
      setNote("Loaded the layout from the pet.");
    } catch (e) {
      setNote(`Could not read the pet: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function update() {
    const link = linkRef.current;
    if (json.length > MAX_JSON) {
      setNote("That layout is too big for the pet. Delete an app or shorten some lines.");
      return;
    }
    if (link && conn === "on") {
      setBusy(true);
      setNote("Sending...");
      try {
        const state = await link.push(json);
        const back = toJson(state.config);
        setDeviceJson(back);
        if (back === json) setNote("Sent. The pet matches the editor.");
        else {
          setCfg(state.config);
          setNote("The pet saved a slightly different layout, so the preview was updated to match.");
        }
      } catch (e) {
        setNote(`Update failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(json);
      setNote("Not connected, so the layout was copied. Connect over Bluetooth to send it directly.");
    } catch {
      setNote("Not connected, and the layout could not be copied automatically.");
    }
  }

  function setTheme(t: Theme) {
    setCfg((c) => ({ ...c, theme: t }));
  }

  async function applyClock() {
    if (!edit) return;
    const target = new Date(shown);
    target.setHours(edit.h, edit.m, 0, 0);
    setClockOff((o) => o + (target.getTime() - shown.getTime()));
    setNow(new Date());
    try {
      await linkRef.current?.syncTime(target);
    } catch {
      setNote("Could not set the clock on the pet.");
    }
    setEdit(null);
  }

  // ---------- render: pieces of the screen ----------
  const item = (c: CSSProperties) => ({ position: "absolute" as const, ...c });

  const menuView = (
    <>
      <div className="pet-clock">{pad2(shown.getHours()) + ":" + pad2(shown.getMinutes())}</div>
      <div className="pet-date">{`${DAYS[shown.getDay()]}, ${shown.getDate()}`}</div>
      <div className="pet-bat">
        <i />
        <i />
        <i />
      </div>
      {cfg.menu.map((id, i) => {
        const dragging = !!drag && drag.id === id;
        const k = dragging ? drag!.pos : i - selS;
        const ak = Math.abs(k);
        const f = fan(k);
        const big = ak < 0.5;
        const box: CSSProperties = {
          left: f.px - LBL_W,
          top: f.py - LBL_H / 2,
          width: LBL_W,
          height: LBL_H,
          lineHeight: `${LBL_H}px`,
          fontSize: big ? 28 : 20,
          transformOrigin: `${LBL_W}px ${LBL_H / 2}px`,
          transform: `rotate(${f.deg}deg)`,
          color: mix(pal.fg, pal.dim, clamp(1 - ak, 0, 1)),
          opacity: Math.max(0, (255 - ak * 85) / 255),
          transition: dragging ? "none" : "left 160ms ease-out, top 160ms ease-out, transform 160ms ease-out, color 160ms, opacity 160ms",
          zIndex: dragging ? 5 : 1,
        };
        return (
          <div key={id} className="pet-item" style={box}>
            <span
              className="pet-grab"
              data-app={id}
              style={{ pointerEvents: ak < 3.2 ? "auto" : "none" }}
              onPointerDown={(e) => menuDown(e, id, i)}
              onPointerMove={menuMove}
              onPointerUp={() => menuUp(i)}
              onPointerCancel={() => menuUp(i)}
            >
              {name(id)}
            </span>
          </div>
        );
      })}
    </>
  );

  const backBtn = (
    <div className="pet-back" onClick={back}>
      Back
    </div>
  );

  const folderView = openFolder ? (
    <>
      <div className="pet-title">{name(openFolder)}</div>
      {backBtn}
      {list.length === 0 && <div className="pet-empty">Right-click to add an app</div>}
      {list.map((id, i) => {
        const slot = i - page * PER_PAGE;
        const dragging = !!drag && drag.id === id;
        if (!dragging && (slot < 0 || slot >= PER_PAGE)) return null;
        const x = dragging ? drag!.pos : SLOT_X0 + slot * SLOT_W;
        return (
          <div
            key={id}
            className="pet-cell"
            data-app={id}
            style={{ left: x, top: 40, transition: dragging ? "none" : "left 160ms ease-out", zIndex: dragging ? 5 : 1 }}
            onPointerDown={(e) => folderDown(e, id, i)}
            onPointerMove={folderMove}
            onPointerUp={() => folderUp(i, id)}
            onPointerCancel={() => folderUp(i, id)}
          >
            <div className={i === fselS ? "pet-icon pet-icon-sel" : "pet-icon"} />
            <div className="pet-cell-name">{name(id)}</div>
          </div>
        );
      })}
      {(page + 1) * PER_PAGE < list.length && (
        <div className="pet-arrow pet-arrow-r" onClick={() => setFsel((page + 1) * PER_PAGE)}>
          →
        </div>
      )}
      {page > 0 && (
        <div className="pet-arrow pet-arrow-l" onClick={() => setFsel((page - 1) * PER_PAGE)}>
          ←
        </div>
      )}
    </>
  ) : null;

  const settingsView = (
    <>
      <div className="pet-title">Settings</div>
      {backBtn}
      <div className="pet-row" style={item({ top: 52 })} onClick={() => { setEdit({ h: shown.getHours(), m: shown.getMinutes() }); go({ k: "clock" }); }}>
        Clock
      </div>
      <div className="pet-row" style={item({ top: 104 })} onClick={() => go({ k: "themes" })}>
        Themes
      </div>
    </>
  );

  const e = edit ?? { h: shown.getHours(), m: shown.getMinutes() };
  const clockView = (
    <>
      <div className="pet-title">Clock</div>
      {backBtn}
      <div className="pet-cap">Set time</div>
      {([["h", 70], ["m", 166]] as const).map(([part, left]) => (
        <div key={part}>
          <div className="pet-step" style={item({ left, top: 50 })} onClick={() => setEdit({ ...e, [part]: (e[part] + 1) % (part === "h" ? 24 : 60) })}>
            ▲
          </div>
          <div className="pet-box" style={item({ left, top: 68 })}>
            {pad2(e[part])}
          </div>
          <div className="pet-step" style={item({ left, top: 128 })} onClick={() => setEdit({ ...e, [part]: (e[part] + (part === "h" ? 23 : 59)) % (part === "h" ? 24 : 60) })}>
            ▼
          </div>
        </div>
      ))}
      <div className="pet-colon">:</div>
      <div className="pet-set" onClick={applyClock}>
        Set
      </div>
    </>
  );

  const themesView = (
    <>
      <div className="pet-title">Themes</div>
      {backBtn}
      {(["dark", "light"] as const).map((t, n) => (
        <div key={t} className="pet-row" style={item({ top: 52 + n * 52 })} onClick={() => setTheme(t)}>
          {t === "dark" ? "Dark mode" : "Light mode"}
          {cfg.theme === t && <span className="pet-tick">✓</span>}
        </div>
      ))}
    </>
  );

  const customApp = view.k === "custom" ? cfg.custom.find((c) => c.id === view.id) : undefined;
  const customView = customApp ? (
    <>
      <div className="pet-title">{name(customApp.id)}</div>
      {backBtn}
      <div className="pet-lines">
        {customApp.items.map((t, n) => (
          <div key={n}>{t}</div>
        ))}
      </div>
    </>
  ) : null;

  const screenView =
    view.k === "folder" ? folderView : view.k === "settings" ? settingsView : view.k === "clock" ? clockView : view.k === "themes" ? themesView : view.k === "custom" ? customView : menuView;

  const synced = conn === "on" && deviceJson === json;

  return (
    <div className="pet-card" onDragOver={() => setOver(true)} onDragLeave={() => setOver(false)} onDrop={(ev) => onDrop(ev, place)}>
      <h1>Your OllO pet!</h1>

      <div className="pet-device" style={{ width: W * SCALE, height: H * SCALE }}>
        <div
          ref={screenRef}
          className="pet-screen"
          data-over={over && place ? "1" : undefined}
          style={
            {
              width: W,
              height: H,
              transform: `scale(${SCALE})`,
              "--bg": pal.bg,
              "--fg": pal.fg,
              "--dim": pal.dim,
              "--box": pal.box,
            } as CSSProperties
          }
          tabIndex={0}
          onKeyDown={onKey}
          onWheel={onWheel}
          onContextMenu={onContextMenu}
        >
          {screenView}
        </div>
      </div>
      <p className="pet-help">Drag a name to move it. Right-click an app to rename or delete it, or an empty spot to add one. You can also drop an app folder or .zip on the window.</p>

      <div className="pet-bar">
        <div className="pet-ble">
          <span className={`pet-dot pet-dot-${conn === "on" ? "on" : "off"}`} />
          <span className="pet-ble-text">
            {conn === "on" && (synced ? "Connected, in sync" : "Connected, changes not sent yet")}
            {conn === "off" && "Not connected"}
            {conn === "scanning" && "Looking for your pet..."}
            {conn === "connecting" && "Connecting..."}
          </span>
          {conn === "on" ? (
            <>
              <button onClick={refreshFromPet} disabled={busy}>PULL</button>
              <button onClick={disconnectPet}>DISCONNECT</button>
            </>
          ) : (
            <button onClick={scan} disabled={conn === "scanning" || conn === "connecting"}>CONNECT</button>
          )}
          {found.map((d) => (
            <button key={d.address} className="pet-found" onClick={() => connectTo(d)}>
              {d.name}
            </button>
          ))}
        </div>
        <div className="pet-actions">
          <button onClick={() => setCfg(DEFAULT_CONFIG)}>RESET</button>
          <button onClick={update} disabled={busy}>UPDATE</button>
        </div>
      </div>
      {note && <p className="pet-note">{note}</p>}

      {ctx && (
        <div className="pet-ctx" style={{ left: ctx.x, top: ctx.y }} onContextMenu={(ev) => ev.preventDefault()}>
          {ctx.items.map((it, n) => (
            <div key={n}>
              {it.sep && n > 0 && <div className="pet-ctx-sep" />}
              <div
                className={it.danger ? "pet-ctx-item pet-ctx-danger" : "pet-ctx-item"}
                onClick={() => {
                  setCtx(null);
                  it.onClick();
                }}
              >
                {it.label}
              </div>
            </div>
          ))}
        </div>
      )}

      {renaming && (
        <div className="pet-modal-bg" onClick={() => setRenaming(null)}>
          <div className="pet-modal" onClick={(ev) => ev.stopPropagation()}>
            <h2>Rename</h2>
            <input
              autoFocus
              value={renaming.value}
              maxLength={MAX_NAME}
              onChange={(ev) => setRenaming({ ...renaming, value: ev.target.value })}
              onKeyDown={(ev) => {
                if (ev.key === "Enter") saveRename();
                else if (ev.key === "Escape") setRenaming(null);
              }}
              onFocus={(ev) => ev.currentTarget.select()}
            />
            <div className="pet-modal-btns">
              <button onClick={() => setRenaming(null)}>CANCEL</button>
              <button onClick={saveRename}>SAVE</button>
            </div>
          </div>
        </div>
      )}

      {confirm && (
        <div className="pet-modal-bg" onClick={() => setConfirm(null)}>
          <div className="pet-modal" onClick={(ev) => ev.stopPropagation()}>
            <p>{confirm.text}</p>
            <div className="pet-modal-btns">
              <button onClick={() => setConfirm(null)}>CANCEL</button>
              <button
                onClick={() => {
                  confirm.onYes();
                  setConfirm(null);
                }}
              >
                DELETE
              </button>
            </div>
          </div>
        </div>
      )}

      {installing && (
        <div className="pet-modal-bg" onClick={() => setInstalling(null)}>
          <div className="pet-modal pet-modal-wide" onClick={(ev) => ev.stopPropagation()}>
            <h2>Add new app</h2>
            <div
              className={over ? "pet-drop pet-drop-over" : "pet-drop"}
              onDragOver={(ev) => {
                ev.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(ev) => {
                ev.stopPropagation();
                onDrop(ev, installing);
              }}
            >
              <strong>Drag your app folder here</strong>
              <span>or a .zip file with a manifest.json inside</span>
            </div>
            <div className="pet-modal-btns pet-modal-left">
              <button onClick={() => dirInput.current?.click()}>CHOOSE FOLDER</button>
              <button onClick={() => zipInput.current?.click()}>CHOOSE .ZIP</button>
            </div>
            {installErr && <p className="pet-err">{installErr}</p>}
            <div className="pet-modal-btns">
              <button onClick={() => setInstalling(null)}>CANCEL</button>
            </div>
            <input
              ref={zipInput}
              type="file"
              accept=".zip,.ollo"
              hidden
              onChange={(ev) => {
                if (ev.target.files?.length) installFrom(() => readPicked(ev.target.files!), installing);
                ev.target.value = "";
              }}
            />
            <input
              ref={dirInput}
              type="file"
              hidden
              {...({ webkitdirectory: "" } as Record<string, string>)}
              onChange={(ev) => {
                if (ev.target.files?.length) installFrom(() => readPicked(ev.target.files!), installing);
                ev.target.value = "";
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
