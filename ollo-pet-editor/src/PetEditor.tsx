import { useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent as RPointerEvent, WheelEvent } from "react";
import "./PetEditor.css";
import { APPS, DEFAULT_CONFIG, loadConfig, moveItem, nameOf, placeApp, placeOf, saveConfig, setCatalog, toJson } from "./petConfig";
import type { AppInfo, FolderId, PetConfig, Place } from "./petConfig";
import { PetLink, scanForPets, stopScanning } from "./bleLink";
import type { DeviceState, PetDevice } from "./bleLink";

// ---- same numbers as the firmware (menu_ui.cpp) so the preview matches the device ----
const W = 320;
const H = 172;
const SCALE = 2; // preview is drawn 2x bigger
const ROW_H = 32;
const CY = 88;
const RIGHT_X = 300;
const LBL_W = 180;
const LBL_H = 26;
const FOCAL = 200;
const PER_PAGE = 3;
const SLOT_X0 = 16;
const SLOT_W = 100;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pad2 = (n: number) => String(n).padStart(2, "0");

interface DragInfo {
  id: string;
  offset: number; // where inside the item the pointer grabbed it
  start: number; // pointer start (px) to tell a click from a drag
  moved: boolean;
  index: number; // index the item ends up at
}

export default function PetEditor() {
  const [cfg, setCfg] = useState<PetConfig>(loadConfig);
  const [sel, setSel] = useState(0);
  const [folder, setFolder] = useState<FolderId | null>(null);
  const [fsel, setFsel] = useState(0);
  const [drag, setDrag] = useState<{ id: string; pos: number } | null>(null);
  const [note, setNote] = useState("");
  const [now, setNow] = useState(new Date());
  const screenRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragInfo | null>(null);

  // ---- Bluetooth ----
  const linkRef = useRef<PetLink | null>(null);
  const [apps, setApps] = useState<AppInfo[]>(APPS);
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

  // derived, always-valid values
  const menuLen = cfg.menu.length;
  const selS = clamp(sel, 0, Math.max(0, menuLen - 1));
  const openFolder: FolderId | null = folder && cfg.menu.includes(folder) ? folder : null;
  const list = openFolder ? cfg.folders[openFolder] : [];
  const fselS = clamp(fsel, 0, Math.max(0, list.length - 1));
  const page = Math.floor(fselS / PER_PAGE);
  const json = toJson(cfg);

  function toScreen(clientX: number, clientY: number) {
    const r = screenRef.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    const s = r.width / W;
    return { x: (clientX - r.left) / s, y: (clientY - r.top) / s };
  }

  function openItem(id: string) {
    const app = apps.find((a) => a.id === id);
    if (app?.isFolder) {
      setFolder(id as FolderId);
      setFsel(0);
      setNote("");
    } else {
      setNote(`${nameOf(id)} has no preview here, it runs on the device.`);
    }
  }

  // ---------- main menu: drag labels up/down ----------
  function menuDown(e: RPointerEvent<HTMLSpanElement>, id: string, i: number) {
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toScreen(e.clientX, e.clientY);
    dragRef.current = { id, offset: p.y - (CY + (i - selS) * ROW_H), start: e.clientY, moved: false, index: i };
  }

  function menuMove(e: RPointerEvent<HTMLSpanElement>) {
    const d = dragRef.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientY - d.start) < 4) return;
    d.moved = true;
    const y = toScreen(e.clientX, e.clientY).y - d.offset;
    setDrag({ id: d.id, pos: y });
    const target = clamp(Math.round(selS + (y - CY) / ROW_H), 0, menuLen - 1);
    d.index = target;
    setCfg((c) => {
      const cur = c.menu.indexOf(d.id);
      return cur === target || cur < 0 ? c : { ...c, menu: moveItem(c.menu, cur, target) };
    });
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
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toScreen(e.clientX, e.clientY);
    dragRef.current = {
      id,
      offset: p.x - (SLOT_X0 + (i - page * PER_PAGE) * SLOT_W),
      start: e.clientX,
      moved: false,
      index: i,
    };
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
    setCfg((c) => {
      const l = c.folders[f];
      const cur = l.indexOf(d.id);
      if (cur === target || cur < 0) return c;
      return { ...c, folders: { ...c.folders, [f]: moveItem(l, cur, target) } };
    });
  }

  function folderUp(i: number) {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!d) return;
    setFsel(d.moved ? d.index : i);
  }

  // ---------- keyboard + wheel (like the device) ----------
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (openFolder) {
      if (e.key === "ArrowRight") setFsel(clamp(fselS + 1, 0, list.length - 1));
      else if (e.key === "ArrowLeft") setFsel(clamp(fselS - 1, 0, list.length - 1));
      else if (e.key === "Escape" || e.key === "Backspace") setFolder(null);
    } else {
      if (e.key === "ArrowDown") setSel(clamp(selS + 1, 0, menuLen - 1));
      else if (e.key === "ArrowUp") setSel(clamp(selS - 1, 0, menuLen - 1));
      else if (e.key === "Enter") openItem(cfg.menu[selS]);
    }
  }

  function onWheel(e: WheelEvent<HTMLDivElement>) {
    if (openFolder) return;
    setSel(clamp(selS + (e.deltaY > 0 ? 1 : -1), 0, menuLen - 1));
  }

  // ---------- panel actions ----------
  function setPlace(id: string, place: Place) {
    setCfg((c) => placeApp(c, id, place));
  }

  function adopt(state: DeviceState) {
    setCatalog(state.apps);
    setApps(state.apps);
    setCfg(state.config);
    setDeviceJson(toJson(state.config));
    setSel(0);
    setFsel(0);
    setFolder(null);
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
    if (link && conn === "on") {
      setBusy(true);
      try {
        const state = await link.push(cfg);
        setDeviceJson(toJson(state.config)); // what the pet says it stored
        setNote(toJson(state.config) === json ? "Sent. The pet matches the editor." : "The pet saved a different layout, check the preview.");
        if (toJson(state.config) !== json) setCfg(state.config);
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
      setNote("Could not copy automatically. Select the text in the box and copy it by hand.");
    }
  }

  // ---------- render ----------
  const menuView = (
    <>
      <div className="pet-clock">
        {pad2(now.getHours())}:{pad2(now.getMinutes())}
      </div>
      <div className="pet-bat">
        <i />
        <i />
        <i />
      </div>
      {cfg.menu.map((id, i) => {
        const dragging = !!drag && drag.id === id;
        const y = drag && drag.id === id ? drag.pos : CY + (i - selS) * ROW_H;
        const dy = y - CY;
        const ak = Math.abs(dy / ROW_H);
        const deg = (Math.atan(-dy / FOCAL) * 180) / Math.PI;
        const c = Math.round(138 + (255 - 138) * Math.max(0, 1 - ak));
        const box: CSSProperties = {
          left: RIGHT_X - LBL_W,
          top: y - LBL_H / 2,
          width: LBL_W,
          height: LBL_H,
          lineHeight: `${LBL_H}px`,
          transformOrigin: `${LBL_W}px ${LBL_H / 2}px`,
          transform: `rotate(${deg}deg)`,
          color: `rgb(${c},${c},${c})`,
          opacity: Math.max(0, (255 - ak * 55) / 255),
          transition: dragging ? "none" : "top 160ms ease-out, transform 160ms ease-out, color 160ms, opacity 160ms",
          zIndex: dragging ? 5 : 1,
        };
        return (
          <div key={id} className="pet-item" style={box}>
            <span
              className="pet-grab"
              style={{ pointerEvents: ak < 3.5 ? "auto" : "none" }}
              onPointerDown={(e) => menuDown(e, id, i)}
              onPointerMove={menuMove}
              onPointerUp={() => menuUp(i)}
              onPointerCancel={() => menuUp(i)}
            >
              {nameOf(id)}
            </span>
          </div>
        );
      })}
    </>
  );

  const folderView = openFolder ? (
    <>
      <div className="pet-title">{nameOf(openFolder)}</div>
      <div className="pet-back" onClick={() => setFolder(null)}>
        Back
      </div>
      {list.map((id, i) => {
        const slot = i - page * PER_PAGE;
        const dragging = !!drag && drag.id === id;
        if (!dragging && (slot < 0 || slot >= PER_PAGE)) return null;
        const x = drag && drag.id === id ? drag.pos : SLOT_X0 + slot * SLOT_W;
        return (
          <div
            key={id}
            className="pet-cell"
            style={{
              left: x,
              top: 40,
              transition: dragging ? "none" : "left 160ms ease-out",
              zIndex: dragging ? 5 : 1,
            }}
            onPointerDown={(e) => folderDown(e, id, i)}
            onPointerMove={folderMove}
            onPointerUp={() => folderUp(i)}
            onPointerCancel={() => folderUp(i)}
          >
            <div className={i === fselS ? "pet-icon pet-icon-sel" : "pet-icon"} />
            <div className="pet-cell-name">{nameOf(id)}</div>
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

  return (
    <div className="pet-card">
      <h1>Your OllO pet!</h1>
      <div className="pet-body">
        <div>
          <div className="pet-device" style={{ width: W * SCALE, height: H * SCALE }}>
            <div
              ref={screenRef}
              className="pet-screen"
              style={{ width: W, height: H, transform: `scale(${SCALE})` }}
              tabIndex={0}
              onKeyDown={onKey}
              onWheel={onWheel}
            >
              {openFolder ? folderView : menuView}
            </div>
          </div>
          <p className="pet-help">
            Drag a name to move it. Click to select, click the selected one to open a folder. Scroll or use the arrow keys.
          </p>
        </div>

        <div className="pet-panel">
          <div className="pet-ble">
            <div className="pet-ble-status">
              <span className={`pet-dot pet-dot-${conn === "on" ? "on" : "off"}`} />
              {conn === "on" && (deviceJson === json ? "Connected, in sync" : "Connected, changes not sent yet")}
              {conn === "off" && "Not connected"}
              {conn === "scanning" && "Looking for your pet..."}
              {conn === "connecting" && "Connecting..."}
            </div>
            {conn === "on" ? (
              <div className="pet-ble-btns">
                <button onClick={refreshFromPet} disabled={busy}>
                  PULL
                </button>
                <button onClick={disconnectPet}>DISCONNECT</button>
              </div>
            ) : (
              <button onClick={scan} disabled={conn === "scanning" || conn === "connecting"}>
                CONNECT
              </button>
            )}
            {found.map((d) => (
              <button key={d.address} className="pet-found" onClick={() => connectTo(d)}>
                {d.name}
              </button>
            ))}
          </div>
          <h2>Apps</h2>
          {apps.map((a) => (
            <div className="pet-row" key={a.id}>
              <span>{a.name}</span>
              <select value={placeOf(cfg, a.id)} onChange={(e) => setPlace(a.id, e.target.value as Place)}>
                <option value="menu">Main menu</option>
                {!a.isFolder && <option value="games">Games</option>}
                {!a.isFolder && <option value="hacking">Hacking tools</option>}
                <option value="hidden">Not installed</option>
              </select>
            </div>
          ))}
          <textarea className="pet-json" readOnly value={json} rows={5} />
          <div className="pet-actions">
            <button onClick={() => setCfg(DEFAULT_CONFIG)}>RESET</button>
            <button onClick={update} disabled={busy}>
              UPDATE
            </button>
          </div>
          {note && <p className="pet-note">{note}</p>}
        </div>
      </div>
    </div>
  );
}
