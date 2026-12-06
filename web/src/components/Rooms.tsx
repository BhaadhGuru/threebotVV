import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { Check, ChevronDown, Copy, Ellipsis, Folder, FolderInput, FolderPlus, MessageSquare, Pencil, Pin, PinOff, Trash2, Users } from "lucide-react";
import { GroupAvatar } from "./Avatar";
import { HoldButton, Menu, Modal, Pill, Spinner, type MenuItem, type MenuPoint } from "./ui";
import { loadRooms, openDialog, removeRoom, saveRoom, saveSettings, selectRoom, toast, useApp } from "../store";
import { type RoomSummary } from "../lib/rooms";
import { copyText } from "../lib/t3";
import { availableSections } from "../lib/sections";

const COLLAPSED_KEY = "threebot.rooms.collapsed";

/** A broken or absent value is not worth crashing the sidebar over. */
function readCollapsed(): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed as Record<string, boolean> : {};
  } catch { return {}; }
}

/** The room row menu, shared by the normal sidebar and the compact one. */
function useRoomMenu() {
  const settings = useApp((s) => s.settings);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [deleting, setDeleting] = useState<RoomSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const openRoomMenu = (point: MenuPoint, room: RoomSummary) => {
    point.preventDefault();
    const { bots, rooms } = useApp.getState();
    const sections = availableSections(settings?.sections, bots, rooms);
    const fail = (error: unknown) => toast(error instanceof Error ? error.message : "Couldn't update the room");
    const move = (section: string | null) => { void saveRoom(room.id, { section }).catch(fail); };
    setMenu({ x: point.clientX, y: point.clientY, items: [
      { label: "Open", icon: <MessageSquare size={14} />, onSelect: () => selectRoom(room.id) },
      { label: "Edit room", icon: <Pencil size={14} />, onSelect: () => openDialog({ kind: "room", id: room.id }) },
      { label: room.pinned ? "Unpin" : "Pin to top", icon: room.pinned ? <PinOff size={14} /> : <Pin size={14} />, onSelect: () => { void saveRoom(room.id, { pinned: !room.pinned }).catch(fail); } },
      {
        label: "Move to",
        icon: <Folder size={14} />,
        items: [
          ...sections.map((name) => ({ label: name, icon: room.section === name ? <Check size={14} /> : <FolderInput size={14} />, onSelect: () => move(name) })),
          { label: "No section", icon: <FolderInput size={14} />, disabled: !room.section, onSelect: () => move(null) },
          {
            label: "New section…",
            icon: <FolderPlus size={14} />,
            onSelect: () => {
              const name = prompt("Section name")?.trim();
              if (!name) return;
              void (async () => {
                if (!sections.includes(name)) await saveSettings({ sections: [...sections, name] });
                await saveRoom(room.id, { section: name });
              })().catch(fail);
            },
          },
        ],
      },
      { label: "Copy link", icon: <Copy size={14} />, onSelect: () => { void copyText(`${location.origin}/?room=${room.id}`).then(() => toast("Copied room link"), () => toast("Couldn't copy the link")); } },
      "divider",
      { label: "Delete room", icon: <Trash2 size={14} />, danger: true, onSelect: () => setDeleting(room) },
    ] });
  };

  const destroy = async () => {
    if (!deleting || busy) return;
    setBusy(true);
    try {
      const result = await removeRoom(deleting.id);
      const failed = result.threads.failed.length;
      toast(failed > 0 ? `Room deleted; ${failed} thread${failed === 1 ? "" : "s"} couldn't be removed` : result.threads.deleted > 0 ? `Room and ${result.threads.deleted} threads deleted` : "Room deleted");
      setDeleting(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't delete the room");
    } finally { setBusy(false); }
  };

  const nodes = (
    <>
      {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
      {deleting && (
        <Modal onClose={() => { if (!busy) setDeleting(null); }} className="w-[340px]">
          <div className="p-5 text-[16px]">Delete “{deleting.name}”?</div>
          <p className="px-5 pb-2 text-[13px] text-muted">Each Bot's thread for this room is deleted in T3 too. This can't be undone.</p>
          <div className="flex justify-end gap-3 p-4">
            <Pill variant="ghost" disabled={busy} onClick={() => setDeleting(null)}>Cancel</Pill>
            <Pill variant="danger" disabled={busy} onClick={() => void destroy()}>{busy && <Spinner />} Delete</Pill>
          </div>
        </Modal>
      )}
    </>
  );

  return { openRoomMenu, nodes };
}

/** The sidebar section: pinned rooms first, then the same sections the Bots use. */
export function RoomsSection({ large = false }: { large?: boolean }) {
  const rooms = useApp((s) => s.rooms);
  const settings = useApp((s) => s.settings);
  const selectedRoom = useApp((s) => s.selectedRoom);
  const page = useApp((s) => s.page);
  const roomSeen = useApp((s) => s.roomSeen);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(readCollapsed);
  const { openRoomMenu, nodes: roomMenu } = useRoomMenu();

  // Rooms that aren't open still get replies: refresh the list now and then so their unread dot
  // and "answering" state don't wait for a reload.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void loadRooms().catch(() => {}); };
    refresh();
    const timer = setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, []);
  // Folding is a view preference: it survives a reload like the sidebar width does.
  useEffect(() => {
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed)); } catch { /* private mode */ }
  }, [collapsed]);

  const { pinned, groups, empty, total } = useMemo(() => {
    const all = Object.values(rooms).sort((a, b) => (b.lastActivityAt ?? b.lastTurnAt ?? "").localeCompare(a.lastActivityAt ?? a.lastTurnAt ?? "") || a.name.localeCompare(b.name));
    const pinnedRooms = all.filter((room) => room.pinned);
    const rest = all.filter((room) => !room.pinned);
    const order = [...(settings?.sections ?? [])];
    for (const room of rest) if (room.section && !order.includes(room.section)) order.push(room.section);
    const grouped = order
      .map((name) => ({ name, rooms: rest.filter((room) => room.section === name) }))
      .filter((group) => group.rooms.length > 0);
    const unassigned = rest.filter((room) => !room.section || !order.includes(room.section));
    if (unassigned.length) grouped.push({ name: grouped.length ? "Unassigned" : "", rooms: unassigned });
    return { pinned: pinnedRooms, groups: grouped, empty: all.length === 0, total: all.length };
  }, [rooms, settings?.sections]);

  const selected = (room: RoomSummary) => page === "room" && selectedRoom === room.id;
  const unread = (room: RoomSummary) => !selected(room) && !!room.lastActivityAt && (!roomSeen[room.id] || room.lastActivityAt > roomSeen[room.id]);
  const fold = (key: string) => setCollapsed((current) => ({ ...current, [key]: !current[key] }));

  return (
    <div className="room-list mb-2">
      <div className="bot-section-title group flex h-7 items-center px-2.5 text-[12.5px] text-muted hover:text-fg">
        <button
          type="button"
          onClick={() => fold("rooms")}
          aria-expanded={!collapsed.rooms}
          aria-label={`Rooms, ${total} room${total === 1 ? "" : "s"}`}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <Users size={12} />
          <span className="flex-1">Rooms</span>
          {collapsed.rooms && <span className="section-count">{total}</span>}
          <ChevronDown size={12} className={clsx("section-chevron opacity-0 transition group-hover:opacity-100", collapsed.rooms && "-rotate-90")} />
        </button>
      </div>
      {!collapsed.rooms && (
        <>
          {pinned.map((room) => <RoomRow key={room.id} room={room} selected={selected(room)} unread={unread(room)} large={large} onMenu={openRoomMenu} />)}
          {groups.map((group) => {
            const key = `section:${group.name}`;
            return (
              <div key={group.name || "_"} className="mb-1">
                {group.name && (
                  <button
                    type="button"
                    onClick={() => fold(key)}
                    aria-expanded={!collapsed[key]}
                    aria-label={`${group.name}, ${group.rooms.length} room${group.rooms.length === 1 ? "" : "s"}`}
                    className="group flex h-7 w-full items-center gap-1 px-2.5 text-[12px] text-muted hover:text-fg"
                  >
                    <span className="min-w-0 flex-1 truncate text-left">{group.name}</span>
                    {collapsed[key] && <span className="section-count">{group.rooms.length}</span>}
                    <ChevronDown size={12} className={clsx("section-chevron opacity-0 transition group-hover:opacity-100", collapsed[key] && "-rotate-90")} />
                  </button>
                )}
                {!collapsed[key] && group.rooms.map((room) => <RoomRow key={room.id} room={room} selected={selected(room)} unread={unread(room)} large={large} onMenu={openRoomMenu} />)}
              </div>
            );
          })}
          {empty && <p className="section-empty px-2.5 py-2 text-[13px] text-muted">No rooms yet</p>}
        </>
      )}
      {roomMenu}
    </div>
  );
}

function RoomRow({ room, selected, unread, large, onMenu }: { room: RoomSummary; selected: boolean; unread: boolean; large: boolean; onMenu: (point: MenuPoint, room: RoomSummary) => void }) {
  const preview = room.running
    ? "Answering…"
    : room.queued > 0
      ? `${room.queued} queued`
      : room.lastText?.trim() || `${room.members.length} Bots · ${room.mode === "roundtable" ? "Roundtable" : "Panel"}`;
  return (
    <div className="relative">
      <HoldButton
        onMenu={(point) => onMenu(point, room)}
        onClick={() => selectRoom(room.id)}
        aria-current={selected ? "page" : undefined}
        aria-label={`Open room ${room.name}${unread ? ", unread" : ""}`}
        className={clsx("bot-row flex w-full items-center gap-3 rounded-[10px] px-2 py-[9px] text-left transition-colors", selected ? "bg-active" : "hover:bg-hover")}
      >
        <span className="relative shrink-0">
          <GroupAvatar members={room.members} size={large ? 44 : 36} />
          {unread && <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full bg-[var(--attention)] ring-2 ring-[var(--bg-sidebar)]" aria-hidden="true" />}
        </span>
        <span className="min-w-0 flex-1 pr-7">
          <span className="bot-row-name block truncate text-[13.5px] leading-5 text-fg">{room.name}</span>
          <span className="bot-row-preview flex min-w-0 items-center gap-1.5 text-[12.5px] leading-[18px] text-muted">
            <span className="min-w-0 truncate">{preview}</span>
          </span>
        </span>
      </HoldButton>
      <button aria-label={`Options for ${room.name}`} title={`Options for ${room.name}`} onClick={(event) => onMenu(event, room)} className="absolute top-1/2 right-1 grid size-8 -translate-y-1/2 place-items-center rounded-full text-muted after:absolute after:-inset-1.5 hover:bg-hover"><Ellipsis size={16} /></button>
    </div>
  );
}

/** The compact sidebar's room avatars, after the Bot avatars. */
export function RoomsCompact() {
  const rooms = useApp((s) => s.rooms);
  const selectedRoom = useApp((s) => s.selectedRoom);
  const page = useApp((s) => s.page);
  const roomSeen = useApp((s) => s.roomSeen);
  const { openRoomMenu, nodes: roomMenu } = useRoomMenu();

  useEffect(() => {
    void loadRooms().catch(() => {});
  }, []);

  const list = Object.values(rooms).sort((a, b) => (b.lastActivityAt ?? b.lastTurnAt ?? "").localeCompare(a.lastActivityAt ?? a.lastTurnAt ?? "") || a.name.localeCompare(b.name));
  if (!list.length) return null;
  const selected = (room: RoomSummary) => page === "room" && selectedRoom === room.id;
  const unread = (room: RoomSummary) => !selected(room) && !!room.lastActivityAt && (!roomSeen[room.id] || room.lastActivityAt > roomSeen[room.id]);
  return (
    <div className="flex w-full flex-col items-center gap-2 border-t border-line pt-3 pb-1">
      {list.map((room) => (
        <HoldButton
          key={room.id}
          type="button"
          onMenu={(point) => openRoomMenu(point, room)}
          onClick={() => selectRoom(room.id)}
          title={room.name}
          aria-label={`Open room ${room.name}${unread(room) ? ", unread" : ""}`}
          aria-current={selected(room) ? "page" : undefined}
          className={clsx("relative grid size-[54px] place-items-center rounded-[14px]", selected(room) ? "bg-active" : "hover:bg-hover")}
        >
          <GroupAvatar members={room.members} size={36} />
          {unread(room) && <span className="absolute right-2 bottom-2 size-2.5 rounded-full bg-[var(--attention)] ring-2 ring-[var(--bg-sidebar)]" aria-hidden="true" />}
        </HoldButton>
      ))}
      {roomMenu}
    </div>
  );
}
