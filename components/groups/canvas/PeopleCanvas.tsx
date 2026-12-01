"use client";

import "@xyflow/react/dist/base.css";
import "./canvas.css";

import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChangeset,
  type NodeProps,
} from "@xyflow/react";
import { useLocale, useTranslations } from "next-intl";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FocusEvent, type KeyboardEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field } from "@/components/ui/Field";
import { IconPencil, IconPlus } from "@/components/ui/icons";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { parentChoices, treeRows } from "@/lib/foretag/tree";
import { canvasPositions, connectCheck, initials, layoutTree, nextFreeSpot, type ConnectCheck } from "@/lib/groups/canvas";
import { asTreeRows, boxMembers, boxName, joinBox, leaveBox, type TreePersonView } from "@/lib/groups/people";
import { ownerOf } from "@/lib/groups/teams";
import { cn } from "@/lib/utils";
import type { CanvasApi, CanvasData, ManagerTo, PersonInput, Who } from "./types";

// The people tree as a canvas (Railway-style, Simon 2026-11-27, people first): a card per person,
// dragged anywhere (the place is saved); an arrow from a person's bottom to another's top means
// "rapporterar till" (one manager each, never a cycle); new people from "+ Lägg till person" or the
// "+" under a card. Admins edit, members look. Every change is optimistic and rolled back when the
// database refuses it. The list (PeopleTree) is the phone view and "Lista".
//
// "Leder tillsammans" (0075): a person dropped on someone's card (dragged card or tray avatar) gets a
// small choice, "Rapporterar till {A}" or "Leder tillsammans med {A}". A box (several heads) is one
// card with every face on it; its pencil (or Enter) opens a menu to edit each head or let one leave.

const PERSON_MIME = "application/x-simon-person";
const GRID = 16;
/** Room for the "Utan plats" tray (top left) and the toolbar (top right) when fitting the view. */
const FIT = { padding: { top: "84px", left: "264px", right: "48px", bottom: "56px" }, maxZoom: 1 } as const;
/** On a phone the canvas is ~360 px wide: 264 px of room on the left leaves no space, the fit gives
 *  up and a card ends up on the canvas's edge (borders.spec: two borders touching). Air all round. */
const FIT_NARROW = { padding: { top: "84px", left: "24px", right: "24px", bottom: "56px" }, maxZoom: 1 } as const;
const NARROW_PX = 640;
const fitFor = () => (typeof window !== "undefined" && window.innerWidth < NARROW_PX ? FIT_NARROW : FIT);
const CARD = { width: 240, height: 96, gapX: 40, gapY: 88 };
/** A box of co-heads (0075): a label, then one row per head. Its height is set, never measured late (no jump). */
const BOX = { label: 36, row: 52, pad: 10 };
const boxHeight = (members: number) => BOX.label + members * BOX.row + BOX.pad;

type PersonNodeData = { person: TreePersonView; managerName: string | null; reports: number; /** A box's heads (first head first), else empty. */ members: TreePersonView[] };
type PersonNode = Node<PersonNodeData, "person">;
type AddNode = Node<Record<string, never>, "add">;
type CanvasNode = PersonNode | AddNode;
type ReportEdge = Edge<{ fresh: boolean }, "reports">;

type Dialogs = { kind: "edit"; id: string } | { kind: "add"; manager: string | null } | { kind: "manager"; key: string } | { kind: "detach"; childId: string } | null;

/** A drop on a card waiting for "Rapporterar till" / "Leder tillsammans med". */
type Choice = { key: string; targetId: string; reports: { ok: true } | { ok: false; why: string }; together: boolean };

interface Ctx {
  isAdmin: boolean;
  choice: Choice | null;
  choose: (how: "reports" | "together" | null) => void;
  hoverTarget: string | null;
  menuFor: string | null;
  setMenuFor: (id: string | null) => void;
  leave: (personId: string) => void;
  dragging: string | null;
  setDragging: (key: string | null) => void;
  open: (d: Dialogs) => void;
  dropOn: (key: string, managerId: string | null) => void;
  askDetach: (childId: string) => void;
  placeAll: () => void;
  placingAll: boolean;
}
const CanvasCtx = createContext<Ctx | null>(null);
const useCanvas = () => use(CanvasCtx)!;

const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const store = {
  get(key: string) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
    } catch {}
  },
};

export default function PeopleCanvas({ data, api }: { data: CanvasData; api: CanvasApi }) {
  return (
    <ReactFlowProvider>
      <Canvas data={data} api={api} />
    </ReactFlowProvider>
  );
}

const whoOf = (p: TreePersonView): Who => (p.personId ? { personId: p.personId } : { userId: p.userId!, name: p.email?.split("@")[0] ?? p.name });

function Canvas({ data, api }: { data: CanvasData; api: CanvasApi }) {
  const t = useTranslations("foretag.tree");
  const tt = useTranslations("foretag.teams");
  const locale = useLocale();
  const flow = useReactFlow<CanvasNode, ReportEdge>();
  // The cards stay hidden until the first fit has placed them: never a frame with a card on the
  // canvas's edge (a double border) or a jump from where they were drawn first.
  const measured = useNodesInitialized();
  const [fitted, setFitted] = useState(false);
  useEffect(() => {
    if (!measured || fitted) return;
    let live = true;
    void Promise.resolve(flow.fitView({ ...fitFor(), duration: 0 })).finally(() => live && setFitted(true));
    return () => {
      live = false;
    };
  }, [measured, fitted, flow]);
  const { orgId, isAdmin } = data;

  // A local copy, optimistic; replaced when the server sends new props (after revalidation).
  const [people, setPeople] = useState(data.people);
  useEffect(() => setPeople(data.people), [data.people]);

  const rows = useMemo(() => asTreeRows(people), [people]);
  const ordered = useMemo(() => treeRows(rows), [rows]);
  const byId = useMemo(() => new Map(people.flatMap((p) => (p.personId ? [[p.personId, p] as const] : []))), [people]);
  const byKey = useMemo(() => new Map(people.map((p) => [p.key, p])), [people]);
  const reportsOf = useCallback((id: string) => people.filter((p) => p.managerId === id && p.placed).length, [people]);
  // Card sizes for the layout: a box is as tall as its rows.
  const sizes = useMemo(() => {
    const heightOf = (id: string) => {
      const n = boxMembers(people, byId.get(id)?.box ?? null).length;
      return n >= 2 ? boxHeight(n) : CARD.height;
    };
    return { ...CARD, heightOf };
  }, [people, byId]);

  const [nodes, setNodes] = useState<CanvasNode[]>([]);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [hoverTarget, setHoverTarget] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [status, setStatus] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [snapOn, setSnapOn] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  useEffect(() => setSnapOn(store.get("tree-canvas-snap") === "1"), []);

  // A dragged avatar that lands on a card unmounts before its dragend: clear it on any drop.
  useEffect(() => {
    const clear = () => setDragging(null);
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
    };
  }, []);

  const say = useCallback((text: string, tone: "ok" | "error" = "ok") => setStatus({ text, tone }), []);
  useEffect(() => {
    if (!status) return;
    const id = window.setTimeout(() => setStatus(null), 5000);
    return () => window.clearTimeout(id);
  }, [status]);

  /** Run a write; count it in `pending` (the "Sparar…" state and data-saving for tests). */
  const run = useCallback(async <T,>(write: () => Promise<T>): Promise<T | null> => {
    setPending((n) => n + 1);
    try {
      return await write();
    } catch {
      return null;
    } finally {
      setPending((n) => n - 1);
    }
  }, []);

  // ---- Nodes: one per person in the tree (+ the "Lägg till person" card for admins), kept in sync.
  useEffect(() => {
    setNodes((prev) => {
      const before = new Map(prev.map((n) => [n.id, n]));
      const placed = canvasPositions(rows, sizes);
      const out: CanvasNode[] = ordered.map(({ group }) => {
        const person = byId.get(group.id)!;
        const old = before.get(group.id) as PersonNode | undefined;
        const manager = person.managerId ? (byId.get(person.managerId)?.name ?? null) : null;
        const reports = reportsOf(group.id);
        const members = person.box ? boxMembers(people, person.box) : [];
        return {
          ...(old ?? {}),
          id: group.id,
          type: "person",
          position: old?.position ?? placed.get(group.id) ?? { x: 0, y: 0 },
          data: { person, managerName: manager, reports, members },
          draggable: isAdmin,
          connectable: isAdmin,
          deletable: false,
          // The card with an open choice sits above its neighbours.
          zIndex: choice?.targetId === group.id ? 1000 : undefined,
          ariaLabel:
            members.length >= 2
              ? t("boxLabel", { names: boxName(people, person), manager: manager ?? "none", reports })
              : t("nodeLabel", { name: person.name, role: person.role ?? "none", manager: manager ?? "none", reports }),
        } satisfies PersonNode;
      });
      if (isAdmin) {
        const old = before.get("__add");
        const count = prev.filter((n) => n.type === "person").length;
        out.push({
          ...(old ?? {}),
          id: "__add",
          type: "add",
          position: old && count === out.length ? old.position : nextFreeSpot(out.map((n) => n.position), CARD),
          data: {},
          draggable: false,
          selectable: false,
          connectable: false,
          deletable: false,
          focusable: false,
        } satisfies AddNode);
      }
      return out;
    });
  }, [ordered, rows, byId, reportsOf, isAdmin, t, people, choice, sizes]);

  const edges: ReportEdge[] = useMemo(
    () =>
      ordered.flatMap(({ group }) => {
        const person = byId.get(group.id)!;
        const manager = person.managerId ? byId.get(person.managerId) : undefined;
        if (!manager) return [];
        const managerName = boxName(people, manager);
        return [
          {
            id: `${manager.personId}->${person.personId}`,
            type: "reports",
            source: manager.personId!,
            target: person.personId!,
            deletable: false,
            selectable: true,
            focusable: true,
            selected: selectedEdge === `${manager.personId}->${person.personId}`,
            ariaLabel: t("edgeLabel", { child: boxName(people, person), manager: managerName }),
            markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
            data: { fresh: fresh.has(person.personId!) },
          } satisfies ReportEdge,
        ];
      }),
    [ordered, byId, fresh, selectedEdge, t, people],
  );

  // ---- Saving positions: after a drag ends or a keyboard move, debounced, never mid-drag.
  const queued = useRef(new Set<string>());
  const timer = useRef<number | null>(null);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const flush = useCallback(async () => {
    timer.current = null;
    const ids = [...queued.current];
    queued.current.clear();
    const positions = ids.flatMap((id) => {
      const n = nodesRef.current.find((x) => x.id === id && x.type === "person");
      return n ? [{ id, x: Math.round(n.position.x * 10) / 10, y: Math.round(n.position.y * 10) / 10 }] : [];
    });
    if (!positions.length) return;
    const r = await run(() => api.savePositions(orgId, positions));
    if (!r?.ok) say(t("failed"), "error");
  }, [api, orgId, run, say, t]);
  const queueSave = useCallback(
    (ids: string[]) => {
      if (!isAdmin) return;
      for (const id of ids) if (id !== "__add") queued.current.add(id);
      // One "pending" for the whole debounce window, counted once when it opens.
      if (timer.current) window.clearTimeout(timer.current);
      else setPending((n) => n + 1);
      timer.current = window.setTimeout(() => {
        setPending((n) => n - 1);
        void flush();
      }, 350);
    },
    [flush, isAdmin],
  );
  /** Take a card out of the pending save (and close the window if it was the only one). */
  const unqueue = useCallback((id: string) => {
    queued.current.delete(id);
    if (queued.current.size || !timer.current) return;
    window.clearTimeout(timer.current);
    timer.current = null;
    setPending((n) => n - 1);
  }, []);
  const onNodesChange = useCallback(
    (changes: NodeChangeset<CanvasNode>) => {
      setNodes((nds) => changes.applyTo(nds));
      const settled = changes.getByType("position").filter((c) => !c.dragging && c.position);
      if (settled.length) queueSave(settled.map((c) => c.id));
    },
    [queueSave],
  );

  // ---- Reporting lines
  const markFresh = (id: string) => {
    setFresh((s) => new Set(s).add(id));
    window.setTimeout(
      () =>
        setFresh((s) => {
          const next = new Set(s);
          next.delete(id);
          return next;
        }),
      900,
    );
  };

  /** Move `person` (optimistically) under `to`; roll back when refused. */
  const setManager = useCallback(
    async (person: TreePersonView, to: ManagerTo) => {
      const before = people;
      const managerId = typeof to === "object" ? to.manager : null;
      const old = person.managerId ? byId.get(person.managerId) : undefined;
      // A box moves as one (0075); out of the tree, only this head goes (leaving the box first).
      const movesBox = (p: TreePersonView) => p.key === person.key || (to !== "none" && person.box !== null && p.box === person.box);
      const base = to === "none" && person.box && person.personId ? leaveBox(people, person.personId) : people;
      setPeople(base.map((p) => (movesBox(p) ? { ...p, placed: to !== "none", managerId } : p)));
      if (managerId && person.personId) markFresh(person.personId);
      const r = await run(() => api.setManager(orgId, whoOf(person), to));
      if (!r?.ok) {
        setPeople(before);
        const reason = r && "reason" in r ? r.reason : undefined;
        const managerName = managerId ? (byId.get(managerId)?.name ?? "") : "";
        say(
          reason === "has_reports"
            ? t("refused.hasReports", { name: person.name })
            : reason === "not_placed"
              ? t("refused.notPlaced", { manager: managerName })
              : reason === "cycle"
                ? t("refused.cycle", { child: person.name, manager: managerName })
                : t("failed"),
          "error",
        );
        return false;
      }
      const manager = managerId ? byId.get(managerId) : undefined;
      if (to === "top") say(t("toTop", { name: person.name }));
      else if (to === "none") say(t("toNone", { name: person.name }));
      else if (old && old.personId !== managerId) say(t("replaced", { child: person.name, manager: manager?.name ?? "", old: old.name }));
      else say(t("connected", { child: person.name, manager: manager?.name ?? "" }));
      return true;
    },
    [api, byId, orgId, people, run, say, t],
  );

  /** "Leder tillsammans med" (0075), optimistic; rolled back when refused. */
  const coHead = useCallback(
    async (person: TreePersonView, withId: string) => {
      if (!person.personId) return false;
      const before = people;
      const target = byId.get(withId);
      const name = target ? boxName(people, target) : "";
      setPeople((ps) => joinBox(ps, person.personId!, withId));
      const r = await run(() => api.setCoHead(orgId, person.personId!, withId));
      if (!r?.ok) {
        setPeople(before);
        const reason = r && "reason" in r ? r.reason : undefined;
        say(
          reason === "has_reports"
            ? t("refusedCoHead.hasReports", { child: person.name })
            : reason === "cycle"
              ? t("refusedCoHead.cycle", { child: person.name, name })
              : reason === "not_placed"
                ? t("refusedCoHead.notPlaced", { name })
                : reason === "bad_team"
                  ? t("refusedCoHead.badTeam")
                  : t("failed"),
          "error",
        );
        return false;
      }
      say(t("joined", { child: person.name, name }));
      return true;
    },
    [api, byId, orgId, people, run, say, t],
  );

  /** "Lämna" (0075): stop co-leading; the others keep the box. */
  const leave = useCallback(
    async (personId: string) => {
      const person = byId.get(personId);
      if (!person) return false;
      const before = people;
      setPeople((ps) => leaveBox(ps, personId));
      const r = await run(() => api.leaveCoHead(orgId, personId));
      if (!r?.ok) {
        setPeople(before);
        say(r && "reason" in r && r.reason === "last_head" ? t("refusedCoHead.lastHead", { name: person.name }) : t("failed"), "error");
        return false;
      }
      say(t("left", { name: person.name }));
      return true;
    },
    [api, byId, orgId, people, run, say, t],
  );

  /**
   * Someone dropped on `targetId`'s card: what may happen? "Leder tillsammans" for a person row who
   * leads nobody alone (a box card moves as a box: only "Rapporterar till"); "Rapporterar till" by
   * the usual check. Null: nothing to choose, do as before.
   */
  const choiceFor = useCallback(
    (person: TreePersonView, targetId: string): Choice | null => {
      const target = byId.get(targetId);
      if (!target || !person.personId || person.personId === targetId) return null;
      const targetBox = target.box ?? targetId;
      const together = !(person.box && (person.box === person.personId || person.box === targetBox)) && !(!person.box && reportsOf(person.personId) > 0);
      if (!together) return null;
      const check = person.placed ? connectCheck(rows, targetId, person.personId) : ({ ok: true, replaces: null } as const);
      const reports = check.ok ? ({ ok: true } as const) : ({ ok: false, why: t(`refused.${check.reason}`, { manager: boxName(people, target), child: person.name }) } as const);
      return { key: person.key, targetId, reports, together };
    },
    [byId, people, reportsOf, rows, t],
  );

  const choose = useCallback(
    (how: "reports" | "together" | null) => {
      const c = choice;
      setChoice(null);
      if (!c || !how) return;
      const person = byKey.get(c.key);
      if (!person) return;
      if (how === "together") void coHead(person, c.targetId);
      else if (c.reports.ok) void setManager(person, { manager: c.targetId });
    },
    [byKey, choice, coHead, setManager],
  );

  const refuse = useCallback(
    (check: Extract<ConnectCheck, { ok: false }>, manager: string, child: string) => say(t(`refused.${check.reason}`, { manager, child }), "error"),
    [say, t],
  );
  const isValidConnection = useCallback((c: Connection | Edge) => connectCheck(rows, c.source, c.target).ok, [rows]);
  const onConnect = useCallback(
    (c: Connection) => {
      const manager = byId.get(c.source);
      const child = byId.get(c.target);
      if (!manager || !child) return;
      const check = connectCheck(rows, c.source, c.target);
      if (!check.ok) return refuse(check, manager.name, child.name);
      void setManager(child, { manager: c.source });
    },
    [byId, refuse, rows, setManager],
  );

  const askDetach = useCallback(
    (childId: string) => {
      const child = byId.get(childId);
      if (!child) return;
      if (!child.managerId) return say(t("noArrow", { name: child.name }), "error");
      setDialog({ kind: "detach", childId });
    },
    [byId, say, t],
  );

  /** An avatar from the tray dropped on a card: reports to that person. */
  const dropOn = useCallback(
    (key: string, managerId: string | null) => {
      const person = byKey.get(key);
      if (!person) return;
      if (managerId) {
        const offer = choiceFor(person, managerId);
        if (offer) return setChoice(offer);
        // Someone outside the tree has no reports: any manager in the tree will do.
        const check = person.placed && person.personId ? connectCheck(rows, managerId, person.personId) : ({ ok: true, replaces: null } as const);
        if (!check.ok) return refuse(check, byId.get(managerId)?.name ?? "", person.name);
        void setManager(person, { manager: managerId });
      } else if (person.placed) {
        void setManager(person, "none");
      }
    },
    [byId, byKey, choiceFor, refuse, rows, setManager],
  );

  // ---- A placed card dragged onto another card: the same choice (the card goes back to where it was).
  const dragStart = useRef<{ id: string; x: number; y: number } | null>(null);
  const cardUnder = useCallback(
    (event: MouseEvent | TouchEvent, draggedId: string): string | null => {
      const point = "changedTouches" in event ? event.changedTouches[0] : event;
      if (!point) return null;
      const at = flow.screenToFlowPosition({ x: point.clientX, y: point.clientY });
      const hit = flow
        .getNodes()
        .find(
          (n) =>
            n.type === "person" &&
            n.id !== draggedId &&
            at.x >= n.position.x &&
            at.x <= n.position.x + (n.measured?.width ?? CARD.width) &&
            at.y >= n.position.y &&
            at.y <= n.position.y + (n.measured?.height ?? CARD.height),
        );
      return hit?.id ?? null;
    },
    [flow],
  );
  const onNodeDragStart = useCallback((_: unknown, node: CanvasNode) => {
    dragStart.current = { id: node.id, ...node.position };
    setChoice(null);
  }, []);
  const onNodeDrag = useCallback(
    (event: MouseEvent | TouchEvent, node: CanvasNode) => {
      const under = node.type === "person" ? cardUnder(event, node.id) : null;
      setHoverTarget((h) => (h === under ? h : under));
    },
    [cardUnder],
  );
  const onNodeDragStop = useCallback(
    (event: MouseEvent | TouchEvent, node: CanvasNode) => {
      setHoverTarget(null);
      const start = dragStart.current;
      dragStart.current = null;
      if (node.type !== "person" || !start || start.id !== node.id) return;
      const targetId = cardUnder(event, node.id);
      if (!targetId) return;
      const person = byId.get(node.id);
      if (!person) return;
      // Back to where it was: a card never stays on top of another. So nothing moved, and the drop
      // position the drag's end queued is not saved: a save in flight while the choice below is
      // open closed it again before anyone could pick (co-lead.spec.ts).
      setNodes((nds) => nds.map((n) => (n.id === node.id ? { ...n, position: { x: start.x, y: start.y } } : n)));
      unqueue(node.id);
      const offer = choiceFor(person, targetId);
      if (offer) return setChoice(offer);
      const check = connectCheck(rows, targetId, node.id);
      if (!check.ok) return refuse(check, boxName(people, byId.get(targetId)!), boxName(people, person));
      void setManager(person, { manager: targetId });
    },
    [byId, cardUnder, choiceFor, people, refuse, rows, setManager, unqueue],
  );

  // ---- "Ordna automatiskt": tidy top-down, animated by the cards' CSS transition.
  const tidy = useCallback(async () => {
    const layout = layoutTree(rows, sizes);
    const spot = nextFreeSpot(layout.values(), CARD);
    setNodes((nds) => nds.map((n) => (n.type === "add" ? { ...n, position: spot } : layout.has(n.id) ? { ...n, position: layout.get(n.id)! } : n)));
    window.setTimeout(() => void flow.fitView({ ...fitFor(), duration: prefersReducedMotion() ? 0 : 450 }), 30);
    const r = await run(() => api.savePositions(orgId, [...layout].map(([id, p]) => ({ id, ...p }))));
    if (!r?.ok) say(t("failed"), "error");
  }, [api, flow, orgId, rows, run, say, sizes, t]);

  // ---- "Lägg ut alla": everyone in "Utan plats" goes on the board at the top (reporting to no one
  // yet), one write each, then a tidy layout. A refused one stays in the tray.
  const [placingAll, setPlacingAll] = useState(false);
  const [tidyAfterPlace, setTidyAfterPlace] = useState(false);
  const placeAll = useCallback(async () => {
    const waiting = people.filter((p) => !p.placed);
    if (!waiting.length || placingAll) return;
    setPlacingAll(true);
    const keys = new Set(waiting.map((p) => p.key));
    setPeople((ps) => ps.map((p) => (keys.has(p.key) ? { ...p, placed: true, managerId: null } : p)));
    let failed = 0;
    for (const p of waiting) {
      const r = await run(() => api.setManager(orgId, whoOf(p), "top"));
      if (!r?.ok) {
        failed++;
        setPeople((ps) => ps.map((q) => (q.key === p.key ? { ...q, placed: false } : q)));
      }
    }
    setPlacingAll(false);
    setTidyAfterPlace(true);
    say(failed ? t("placeAllPartly", { failed }) : t("placeAllDone", { count: waiting.length }), failed ? "error" : "ok");
  }, [api, orgId, people, placingAll, run, say, t]);
  // Tidy once the placed cards are in `rows` (the next render).
  useEffect(() => {
    if (!tidyAfterPlace) return;
    setTidyAfterPlace(false);
    void tidy();
  }, [tidyAfterPlace, tidy]);

  // ---- Keyboard: Enter edits the focused card, Delete removes the arrow above it (or the selected arrow).
  const onKeyDownCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (!isAdmin || target.closest("input, select, textarea, button, [role=dialog]")) return;
    const nodeId = target.classList.contains("react-flow__node") ? target.dataset.id : undefined;
    const edgeId = target.closest(".react-flow__edge")?.getAttribute("data-id") ?? selectedEdge;
    if (e.key === "Enter" && nodeId && nodeId !== "__add") {
      e.preventDefault();
      e.stopPropagation();
      // A box: the menu (edit each head, or let one leave).
      if (byId.get(nodeId)?.box) setMenuFor(nodeId);
      else setDialog({ kind: "edit", id: nodeId });
    } else if (e.key === "Delete" || e.key === "Backspace") {
      const childId = nodeId && nodeId !== "__add" ? nodeId : edgeId ? edgeId.split("->")[1] : null;
      if (!childId) return;
      e.preventDefault();
      e.stopPropagation();
      askDetach(childId);
    }
  };
  // A card that gets keyboard focus is selected, so the arrow keys move it at once.
  const onFocusCapture = (e: FocusEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (!isAdmin || !el.classList.contains("react-flow__node") || !el.matches(":focus-visible")) return;
    const id = el.dataset.id;
    setNodes((nds) => nds.map((n) => (n.selected === (n.id === id) ? n : { ...n, selected: n.id === id })));
  };

  const ctx: Ctx = {
    isAdmin,
    dragging,
    setDragging,
    open: setDialog,
    dropOn,
    askDetach,
    placeAll: () => void placeAll(),
    placingAll,
    choice,
    choose,
    hoverTarget,
    menuFor,
    setMenuFor,
    leave: (id) => void leave(id),
  };
  const unplaced = people.filter((p) => !p.placed);
  const addSpot = nodes.find((n) => n.type === "add")?.position ?? null;
  const teamOf = (managerName: string) => tt("team", { owner: ownerOf(managerName, locale) });

  const detachChild = dialog?.kind === "detach" ? (byId.get(dialog.childId) ?? null) : null;
  const detachManager = detachChild?.managerId ? (byId.get(detachChild.managerId) ?? null) : null;

  return (
    <CanvasCtx value={ctx}>
      <div
        className={cn("tree-canvas relative h-[min(72vh,52rem)] min-h-[32rem] overflow-hidden rounded-lg border border-line bg-board", connecting && "is-connecting")}
        role="region"
        aria-label={t("region")}
        aria-describedby="tree-canvas-help"
        data-saving={pending > 0 ? "1" : "0"}
        data-fitted={fitted ? "1" : undefined}
        onKeyDownCapture={onKeyDownCapture}
        onFocusCapture={onFocusCapture}
      >
        <p id="tree-canvas-help" className="sr-only">
          {isAdmin ? `${t("help")} ${t("keyboardHelp")}` : t("readOnlyHelp")}
        </p>
        <ReactFlow<CanvasNode, ReportEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={onNodesChange}
          onNodeDragStart={onNodeDragStart}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onConnect={onConnect}
          onConnectStart={() => setConnecting(true)}
          onConnectEnd={() => setConnecting(false)}
          isValidConnection={isValidConnection}
          onEdgeClick={(_, edge) => setSelectedEdge(edge.id)}
          onPaneClick={() => {
            setSelectedEdge(null);
            setChoice(null);
          }}
          onNodeDoubleClick={(_, node) => isAdmin && node.type === "person" && (byId.get(node.id)?.box ? setMenuFor(node.id) : setDialog({ kind: "edit", id: node.id }))}
          nodesDraggable={isAdmin}
          nodesConnectable={isAdmin}
          nodesFocusable
          edgesFocusable
          elementsSelectable
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          snapToGrid={snapOn}
          snapGrid={[GRID, GRID]}
          fitView
          fitViewOptions={fitFor()}
          defaultViewport={{ x: fitFor() === FIT_NARROW ? 24 : 264, y: 84, zoom: 1 }}
          minZoom={0.2}
          maxZoom={1.75}
          nodeDragThreshold={2}
          connectionRadius={36}
          proOptions={{ hideAttribution: true }}
          ariaLabelConfig={{
            "node.a11yDescription.default": isAdmin ? t("nodeDescription") : t("nodeDescriptionReadOnly"),
            "node.a11yDescription.keyboardDisabled": isAdmin ? t("nodeDescription") : t("nodeDescriptionReadOnly"),
            "node.a11yDescription.ariaLiveMessage": ({ direction }: { direction: string }) =>
              t("movedCard", { direction: t(`directions.${direction as "up" | "down" | "left" | "right"}`) }),
            "edge.a11yDescription.default": isAdmin ? t("edgeDescription") : "",
            "controls.ariaLabel": t("controls"),
            "controls.zoomIn.ariaLabel": t("zoomIn"),
            "controls.zoomOut.ariaLabel": t("zoomOut"),
            "controls.fitView.ariaLabel": t("fit"),
            "minimap.ariaLabel": t("minimap"),
          }}
        >
          <Background variant={BackgroundVariant.Dots} gap={GRID * 1.5} size={1.25} />
          <Controls showInteractive={false} position="bottom-left" />
          <MiniMap position="bottom-right" pannable zoomable nodeBorderRadius={8} className="tree-minimap" nodeClassName={(n) => (n.type === "add" ? "tree-minimap-add" : "tree-minimap-node")} />
          <Panel position="top-left" className="!m-3">
            <Tray people={unplaced} />
          </Panel>
          {isAdmin && (
            <Panel position="top-right" className="!m-3 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => void tidy()}>
                {t("tidy")}
              </Button>
              <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md border border-control bg-surface px-2 text-sm">
                <input
                  type="checkbox"
                  checked={snapOn}
                  onChange={(e) => {
                    setSnapOn(e.target.checked);
                    store.set("tree-canvas-snap", e.target.checked ? "1" : "0");
                  }}
                />
                {t("snap")}
              </label>
            </Panel>
          )}
          <Panel position="bottom-center" className="pointer-events-none !mb-4">
            <p
              role="status"
              aria-live="polite"
              className={cn(
                "rounded-md px-3 py-1.5 text-sm shadow-lift transition-opacity duration-200",
                status || pending > 0 ? "bg-surface opacity-100" : "opacity-0",
                status?.tone === "error" && "text-red",
              )}
            >
              {status?.text ?? (pending > 0 ? t("saving") : "")}
            </p>
          </Panel>
        </ReactFlow>
      </div>

      <PersonDialog
        dialog={dialog}
        close={() => setDialog(null)}
        people={people}
        byId={byId}
        onAdd={async (input, to) => {
          const manager = typeof to === "object" ? (nodes.find((n) => n.id === to.manager)?.position ?? null) : null;
          const at = manager && typeof to === "object" ? { x: manager.x, y: manager.y + sizes.heightOf(to.manager) + CARD.gapY } : addSpot;
          const r = await run(() => api.addPerson(orgId, input, to, at));
          if (!r?.ok) {
            say(r && "reason" in r && r.reason === "duplicate" ? t("failed") : t("failed"), "error");
            return false;
          }
          const view: TreePersonView = {
            box: null,
            key: `p:${r.id}`,
            personId: r.id,
            userId: null,
            name: input.name,
            role: input.role || null,
            email: input.email || null,
            admin: false,
            you: false,
            placed: to !== "none",
            managerId: typeof to === "object" ? to.manager : null,
            canvas_x: at?.x ?? null,
            canvas_y: at?.y ?? null,
          };
          setPeople((ps) => [...ps, view]);
          if (typeof to === "object") markFresh(r.id);
          say(t("added", { name: input.name }));
          return true;
        }}
        onEdit={async (person, input, to) => {
          const before = people;
          setPeople(people.map((p) => (p.key === person.key ? { ...p, name: input.name, role: input.role || null, email: input.email || null } : p)));
          const changedInfo = input.name !== person.name || input.role !== (person.role ?? "") || input.email !== (person.email ?? "");
          if (changedInfo && person.personId) {
            const r = await run(() => api.editPerson(orgId, person.personId!, input));
            if (!r?.ok) {
              setPeople(before);
              say(t("failed"), "error");
              return false;
            }
          }
          const now = !person.placed ? "none" : (person.managerId ?? "top");
          const next = typeof to === "object" ? to.manager : to;
          if (next !== now) return setManager({ ...person, name: input.name }, to);
          say(t("saved"));
          return true;
        }}
        onManager={(person, to) => void setManager(person, to)}
        onTogether={(person, withId) => (withId ? coHead(person, withId) : person.personId ? leave(person.personId) : Promise.resolve(false))}
      />
      <Dialog open={detachChild !== null && detachManager !== null} onOpenChange={(o) => !o && setDialog(null)}>
        {detachChild && detachManager && (
          <DialogContent>
            <DialogBody>
              <DialogTitle>{t("detachTitle", { manager: detachManager.name, child: detachChild.name })}</DialogTitle>
              <DialogDescription>{t("detachText", { child: detachChild.name, team: teamOf(detachManager.name) })}</DialogDescription>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setDialog(null)} autoFocus>
                {t("cancel")}
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  setSelectedEdge(null);
                  setDialog(null);
                  void setManager(detachChild, "top");
                }}
              >
                {t("detach")}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </CanvasCtx>
  );
}

// ---------------------------------------------------------------------------------------------
// Cards

const PALETTE = ["#e8f1fd", "#e9f8ee", "#fdf1e3", "#f3eefc", "#fdecee", "#eaf6f8"];
const tint = (key: string) => PALETTE[[...key].reduce((s, c) => (s * 31 + c.charCodeAt(0)) >>> 0, 7) % PALETTE.length];

function Face({ person, size = "md" }: { person: TreePersonView; size?: "md" | "lg" }) {
  return (
    <span
      aria-hidden
      className={cn("inline-flex flex-none items-center justify-center rounded-full font-semibold text-[#171717]", size === "lg" ? "size-11 text-sm" : "size-9 text-xs")}
      style={{ background: tint(person.key) }}
    >
      {initials(person.name)}
    </span>
  );
}

function PersonCard({ id, data, selected, dragging: lifted }: NodeProps<PersonNode>) {
  const t = useTranslations("foretag.tree");
  const ctx = useCanvas();
  const [over, setOver] = useState(false);
  const { person, reports, members } = data;
  const box = members.length >= 2;
  const names = box ? members.map((m) => m.name).join(" · ") : person.name;
  const accepts = (e: DragEvent) => ctx.isAdmin && e.dataTransfer.types.includes(PERSON_MIME);
  const hovered = over || ctx.hoverTarget === id;
  const choosing = ctx.choice?.targetId === id ? ctx.choice : null;
  const pencil = "nodrag nopan inline-flex size-7 flex-none items-center justify-center rounded-md text-ink-3 hover:bg-sunk hover:text-ink";
  return (
    <div
      data-person-card={person.name}
      data-box={box ? names : undefined}
      // A box's height is set from its rows, so the layout reserves exactly this (no jump when it lands).
      style={box ? { height: boxHeight(members.length) } : undefined}
      className={cn(
        "group-card relative w-[240px] rounded-lg border bg-surface text-ink",
        box ? "flex flex-col px-3 pt-2 pb-[10px]" : "flex items-center gap-3 px-3 py-3",
        selected ? "border-blue ring-2 ring-blue/25" : "border-line",
        (hovered || choosing) && "border-blue bg-blue-wash",
        lifted && "is-lifted",
      )}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!accepts(e)) return;
        e.preventDefault();
        ctx.dropOn(e.dataTransfer.getData(PERSON_MIME), id);
      }}
    >
      <Handle type="target" position={Position.Top} isConnectable={ctx.isAdmin} aria-hidden className="tree-handle" />
      {box ? (
        <>
          <div className="flex h-[26px] flex-none items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-ink-3 uppercase">
              {t("together")}
              {reports > 0 && <span className="font-normal tracking-normal normal-case"> · {t("reports", { count: reports })}</span>}
            </p>
            {ctx.isAdmin && (
              <DropdownMenu open={ctx.menuFor === id} onOpenChange={(o) => ctx.setMenuFor(o ? id : null)}>
                <DropdownMenuTrigger asChild>
                  <button type="button" tabIndex={-1} className={cn(pencil, "-mr-1")} aria-label={t("boxMenu", { names })}>
                    <IconPencil size={14} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="nodrag nopan" aria-label={t("boxMenu", { names })}>
                  {members.map((m) => (
                    <DropdownMenuItem key={m.key} onSelect={() => ctx.open({ kind: "edit", id: m.personId! })}>
                      {t("editMember", { name: m.name })}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  {members.map((m) => (
                    <DropdownMenuItem key={`leave-${m.key}`} hint={t("leaveHint")} onSelect={() => ctx.leave(m.personId!)}>
                      {t("leave", { name: m.name })}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          <ul className="flex flex-col">
            {members.map((m) => (
              <li key={m.key} className="face-in flex h-[52px] items-center gap-3 border-t border-line first:border-t-0">
                <Face person={m} />
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-sm leading-5 font-semibold" title={m.name}>
                    {m.name}
                    {m.you && <span className="ml-1 font-normal text-ink-3">{t("youMark")}</span>}
                  </h3>
                  {(m.role || m.admin) && (
                    <p className="flex min-w-0 items-center gap-1.5 text-xs text-ink-2">
                      {m.role && <span className="truncate" title={m.role}>{m.role}</span>}
                      {m.admin && <Badge tone="info">{t("admin")}</Badge>}
                    </p>
                  )}
                </div>
                {ctx.isAdmin && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" tabIndex={-1} className={cn(pencil, "-mr-1")} aria-label={t("edit", { name: m.name })}>
                        <IconPencil size={14} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="nodrag nopan" aria-label={t("edit", { name: m.name })}>
                      <DropdownMenuItem onSelect={() => ctx.open({ kind: "edit", id: m.personId! })}>{t("editMember", { name: m.name })}</DropdownMenuItem>
                      <DropdownMenuItem hint={t("leaveHint")} onSelect={() => ctx.leave(m.personId!)}>
                        {t("leave", { name: m.name })}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <Face person={person} size="lg" />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm leading-5 font-semibold" title={person.name}>
              {person.name}
              {person.you && <span className="ml-1 font-normal text-ink-3">{t("youMark")}</span>}
            </h3>
            {person.role && <p className="truncate text-xs text-ink-2">{person.role}</p>}
            <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-3">
              {person.admin && <Badge tone="info">{t("admin")}</Badge>}
              {reports > 0 && <span>{t("reports", { count: reports })}</span>}
            </p>
          </div>
          {ctx.isAdmin && (
            <button type="button" tabIndex={-1} className={cn(pencil, "-mt-6 -mr-1 self-start")} aria-label={t("edit", { name: person.name })} onClick={() => ctx.open({ kind: "edit", id })}>
              <IconPencil size={14} />
            </button>
          )}
        </>
      )}
      {ctx.isAdmin && (
        <button
          type="button"
          tabIndex={-1}
          className="add-report nodrag nopan absolute -bottom-3 left-1/2 inline-flex size-6 translate-x-3 items-center justify-center rounded-full border border-control bg-surface text-ink-2 shadow-sm hover:border-ink-3 hover:text-ink"
          aria-label={t("addReport", { name: names })}
          onClick={() => ctx.open({ kind: "add", manager: id })}
        >
          <IconPlus size={12} />
        </button>
      )}
      {hovered && !choosing && <p className="pointer-events-none absolute inset-x-0 -bottom-7 text-center text-xs font-medium text-blue">{t("dropChoose", { name: names })}</p>}
      {choosing && <ChoiceMenu choice={choosing} name={names} />}
      <Handle type="source" position={Position.Bottom} isConnectable={ctx.isAdmin} aria-hidden className="tree-handle" />
    </div>
  );
}

/** "Rapporterar till {A}" / "Leder tillsammans med {A}": floats under the card (a shadow, no frame). Esc or a click outside cancels. */
function ChoiceMenu({ choice, name }: { choice: Choice; name: string }) {
  const t = useTranslations("foretag.tree");
  const ctx = useCanvas();
  const reportsRef = useRef<HTMLButtonElement>(null);
  const togetherRef = useRef<HTMLButtonElement>(null);
  useEffect(() => (choice.reports.ok ? reportsRef : togetherRef).current?.focus(), [choice.reports.ok]);
  const item =
    "flex w-full flex-col items-start gap-0.5 rounded-md px-3 py-2 text-left text-sm font-medium transition-colors hover:bg-sunk focus-visible:bg-sunk focus-visible:outline-none active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11";
  return (
    <div
      role="group"
      aria-label={t("dropChoose", { name })}
      data-choice
      className="choice-menu nodrag nopan absolute top-full left-1/2 z-10 mt-3 w-[17rem] -translate-x-1/2 rounded-lg bg-surface p-1 text-ink shadow-lift"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          ctx.choose(null);
        }
      }}
    >
      <button ref={reportsRef} type="button" className={item} disabled={!choice.reports.ok} onClick={() => ctx.choose("reports")}>
        <span>{t("chooseReports", { name })}</span>
        {!choice.reports.ok && <span className="text-xs font-normal text-ink-3">{choice.reports.why}</span>}
      </button>
      <button ref={togetherRef} type="button" className={item} onClick={() => ctx.choose("together")}>
        <span>{t("chooseTogether", { name })}</span>
        <span className="text-xs font-normal text-ink-3">{t("chooseTogetherHint")}</span>
      </button>
      <button type="button" className={cn(item, "text-ink-2")} onClick={() => ctx.choose(null)}>
        {t("cancel")}
      </button>
    </div>
  );
}

function AddCard() {
  const t = useTranslations("foretag.tree");
  const ctx = useCanvas();
  return (
    <button
      type="button"
      onClick={() => ctx.open({ kind: "add", manager: null })}
      className="nodrag nopan flex h-[72px] w-[240px] items-center justify-center gap-2 rounded-lg border border-dashed border-control bg-surface/60 text-sm font-medium text-ink-2 transition-colors hover:border-ink-3 hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-focus"
    >
      <IconPlus size={18} />
      {t("addPerson")}
    </button>
  );
}

function Tray({ people }: { people: TreePersonView[] }) {
  const t = useTranslations("foretag.tree");
  const ctx = useCanvas();
  const [over, setOver] = useState(false);
  if (!people.length && !ctx.isAdmin) return null;
  return (
    <section
      aria-labelledby="tray-title"
      data-tray
      className={cn("w-56 rounded-lg border bg-surface/95 p-3 shadow-lift backdrop-blur-sm", over ? "border-blue bg-blue-wash" : "border-line")}
      onDragOver={(e) => {
        if (!ctx.isAdmin || !e.dataTransfer.types.includes(PERSON_MIME)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!ctx.isAdmin || !e.dataTransfer.types.includes(PERSON_MIME)) return;
        e.preventDefault();
        ctx.dropOn(e.dataTransfer.getData(PERSON_MIME), null);
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id="tray-title" className="text-sm font-semibold">
          {t("unplaced")} <span className="font-normal text-ink-3">{people.length}</span>
        </h3>
        {ctx.isAdmin && people.length > 0 && (
          <button
            type="button"
            onClick={ctx.placeAll}
            disabled={ctx.placingAll}
            className="nodrag nopan inline-flex min-h-7 items-center rounded-md bg-sunk px-2 text-xs font-medium text-ink-2 transition-colors hover:bg-ink hover:text-on-ink focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50"
          >
            {ctx.placingAll ? t("placingAll") : t("placeAll")}
          </button>
        )}
      </div>
      {people.length ? (
        <ul className="mt-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
          {people.map((p) => (
            <li key={p.key}>
              {ctx.isAdmin ? (
                <button
                  type="button"
                  draggable
                  data-person={p.name}
                  title={p.name}
                  className={cn(
                    "nodrag nopan inline-flex cursor-grab rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:cursor-grabbing",
                    ctx.dragging === p.key && "opacity-40",
                  )}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(PERSON_MIME, p.key);
                    e.dataTransfer.effectAllowed = "move";
                    ctx.setDragging(p.key);
                  }}
                  onDragEnd={() => ctx.setDragging(null)}
                  onClick={() => ctx.open({ kind: "manager", key: p.key })}
                >
                  <Face person={p} />
                  <span className="sr-only">{t("personLabel", { name: p.name, you: p.you ? "yes" : "no" })}</span>
                </button>
              ) : (
                <span className="inline-flex" title={p.name}>
                  <Face person={p} />
                  <span className="sr-only">{p.name}</span>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-xs text-ink-3">{ctx.dragging ? t("unplacedDrop") : t("unplacedEmpty")}</p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Arrows: a soft curve from the manager's bottom to the report's top, drawn in when it is new.

function ReportArrow({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, selected, data }: EdgeProps<ReportEdge>) {
  const t = useTranslations("foretag.tree");
  const ctx = useCanvas();
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  return (
    <>
      <BaseEdge path={path} markerEnd={markerEnd} className={cn("tree-arrow", data?.fresh && "is-fresh", selected && "is-selected")} pathLength={1} interactionWidth={24} />
      {selected && ctx.isAdmin && (
        <EdgeLabelRenderer>
          <div className="nodrag nopan pointer-events-auto absolute" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
            <Button size="sm" variant="secondary" onClick={() => ctx.askDetach(id.split("->")[1])}>
              {t("detach")}
            </Button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const NODE_TYPES = { person: PersonCard, add: AddCard };
const EDGE_TYPES = { reports: ReportArrow };

// ---------------------------------------------------------------------------------------------
// The person dialog: add (optionally under someone), edit, or just "Rapporterar till".

function managerValue(p: TreePersonView | null): string {
  if (!p) return "top";
  return !p.placed ? "none" : (p.managerId ?? "top");
}
const toOf = (v: string): ManagerTo => (v === "top" || v === "none" ? v : { manager: v });

function PersonDialog({
  dialog,
  close,
  people,
  byId,
  onAdd,
  onEdit,
  onManager,
  onTogether,
}: {
  dialog: Dialogs;
  close: () => void;
  people: TreePersonView[];
  byId: Map<string, TreePersonView>;
  onAdd: (input: PersonInput, to: ManagerTo) => Promise<boolean>;
  onEdit: (person: TreePersonView, input: PersonInput, to: ManagerTo) => Promise<boolean>;
  onManager: (person: TreePersonView, to: ManagerTo) => void;
  /** 0075: lead together with someone (a person id), or stop (null). */
  onTogether: (person: TreePersonView, withId: string | null) => Promise<boolean>;
}) {
  const t = useTranslations("foretag.tree");
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const kind = dialog?.kind;
  const person =
    dialog?.kind === "edit" ? (byId.get(dialog.id) ?? null) : dialog?.kind === "manager" ? (people.find((p) => p.key === dialog.key) ?? null) : null;
  useEffect(() => setConfirmRemove(false), [dialog]);
  const open = kind === "add" || ((kind === "edit" || kind === "manager") && person !== null);
  const rows = asTreeRows(people);
  // A box moves as one: its choices are the box row's (0075).
  const allowed = new Set((person?.personId ? parentChoices(rows, person.box ?? person.personId) : rows).map((r) => r.id));
  const options = treeRows(rows).filter((r) => allowed.has(r.group.id));
  const initial = dialog?.kind === "add" ? (dialog.manager ?? "top") : managerValue(person);
  // In a box the others keep the team: leaving the tree is fine (0075).
  const hasReports = person?.personId && !person.box ? people.some((p) => p.managerId === person.personId && p.placed) : false;
  const togetherNow = person?.box ?? "";
  const togetherOptions = person?.personId ? treeRows(rows).filter((r) => r.group.id !== person.personId || person.box) : [];
  const manager = dialog?.kind === "add" && dialog.manager ? byId.get(dialog.manager) : undefined;

  const select = (
    <div className="flex flex-col gap-2">
      <Label htmlFor="canvas-person-manager">{person ? t("reportsToFor", { name: person.name }) : t("reportsTo")}</Label>
      <NativeSelect id="canvas-person-manager" name="to" defaultValue={initial} autoFocus={kind === "manager"}>
        <option value="top">{t("top")}</option>
        <option value="none" disabled={hasReports}>
          {t("none")}
        </option>
        {options.map((r) => (
          <option key={r.group.id} value={r.group.id}>
            {`${" ".repeat(r.depth)}${r.group.name}`}
          </option>
        ))}
      </NativeSelect>
      <p className="text-xs text-ink-3">{person?.box ? t("boxMoves", { name: person.name }) : t("topHint")}</p>
    </div>
  );

  // "Leder tillsammans med …" (edit only): the keyboard and screen-reader way to the canvas's choice.
  const together = kind === "edit" && person?.personId && (
    <div className="flex flex-col gap-2">
      <Label htmlFor="canvas-person-together">{t("leadsWithFor", { name: person.name })}</Label>
      <NativeSelect id="canvas-person-together" name="with" defaultValue={togetherNow} disabled={hasReports}>
        <option value="">{t("leadsAlone")}</option>
        {togetherOptions.map((r) => (
          <option key={r.group.id} value={r.group.id}>
            {`${" ".repeat(r.depth)}${r.group.name}`}
          </option>
        ))}
      </NativeSelect>
      <p className="text-xs text-ink-3">{hasReports ? t("leadsWithBlocked", { name: person.name }) : t("leadsWithHint")}</p>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      {open && (
        <DialogContent aria-describedby={undefined}>
          <form
            // A plain submit, not a form action: the optimistic updates below must render as
            // ordinary updates (inside an action's transition they would wait for the server and
            // fight the canvas's own sync renders).
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const input = {
                name: form.get("name")?.toString().trim() ?? person?.name ?? "",
                role: form.get("role")?.toString().trim() ?? person?.role ?? "",
                email: form.get("email")?.toString().trim() ?? person?.email ?? "",
              };
              const to = toOf(form.get("to")?.toString() ?? "top");
              if (kind === "manager" && person) {
                onManager(person, to);
                close();
                return;
              }
              if (!input.name) return;
              setBusy(true);
              // A new "Leder tillsammans med" decides the place; otherwise "Rapporterar till" does.
              const withValue = form.get("with")?.toString();
              const togetherChanged = kind === "edit" && withValue !== undefined && withValue !== togetherNow;
              const ok =
                kind === "add"
                  ? await onAdd(input, to)
                  : togetherChanged
                    ? (await onEdit(person!, input, managerValue(person) === "none" ? "none" : toOf(managerValue(person)))) && (await onTogether(person!, withValue || null))
                    : await onEdit(person!, input, to);
              setBusy(false);
              if (ok) close();
            }}
          >
            <DialogBody>
              <DialogTitle>
                {kind === "add" ? (manager ? t("addReport", { name: manager.name }) : t("addTitle")) : kind === "manager" ? t("managerTitle", { name: person!.name }) : t("editTitle", { name: person!.name })}
              </DialogTitle>
              {kind !== "manager" && (
                <>
                  <Field id="canvas-person-name" name="name" label={t("name")} defaultValue={person?.name ?? ""} required maxLength={100} autoFocus />
                  <Field id="canvas-person-email" name="email" type="email" label={t("email")} hint={t("emailHint")} defaultValue={person?.personId ? (person.email ?? "") : ""} maxLength={254} />
                  <Field id="canvas-person-role" name="role" label={t("role")} defaultValue={person?.role ?? ""} maxLength={40} />
                </>
              )}
              {select}
              {together}
              {kind === "edit" && person?.placed && (
                <div className="mt-1 border-t border-line pt-3">
                  {hasReports ? (
                    <p className="text-xs text-ink-3">{t("refused.hasReports", { name: person.name })}</p>
                  ) : confirmRemove ? (
                    <div className="flex flex-col items-start gap-2">
                      <p className="text-xs text-ink-2">{t("removeText", { name: person.name })}</p>
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          onManager(person, "none");
                          close();
                        }}
                      >
                        {t("removeConfirm", { name: person.name })}
                      </Button>
                    </div>
                  ) : (
                    <Button type="button" size="sm" variant="danger-quiet" onClick={() => setConfirmRemove(true)}>
                      {t("removeFromTree")}
                    </Button>
                  )}
                </div>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                {t("cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={busy} icon={kind === "add" ? <IconPlus /> : undefined}>
                {busy ? t("adding") : kind === "add" ? t("add") : t("save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
