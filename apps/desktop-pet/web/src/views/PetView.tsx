import { turnTiming } from "../lib/taskRows";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { type BotMood } from "../components/KivoBot";
import { KivoAvatar } from "../components/ui";
import { activityFor } from "../lib/activity";
import { clusterMood, filterVisibleGroups, groupAgents } from "../lib/aggregate";
import { desktop } from "../lib/desktop";
import { fmtTps } from "../lib/format";
import { useKivo } from "../lib/store";

export function PetView() {
  const { nodes, settings, source } = useKivo();
  const groups = filterVisibleGroups(groupAgents(nodes), settings.hiddenAgents);
  const connected = source !== "offline";
  const mood = clusterMood(groups, connected) as BotMood;
  const approvals = groups.reduce((n, g) => n + g.approvals.length, 0);
  const working = groups.filter((g) => g.active.length > 0);
  const totalTps = groups.reduce((n, g) => n + g.tokPerSec, 0);
  // The pet mirrors what the busiest agent is doing (typing, terminal, searching ...)
  const lead = groups.find((g) => g.state === "waiting_approval") ?? working[0];
  const petActivity = lead ? activityFor(lead.state, { tool: lead.lead?.currentTool, step: lead.lead?.currentStep }) : undefined;

  const [look, setLook] = useState({ x: 0, y: 0 });
  const [hover, setHover] = useState(false);
  const [flash, setFlash] = useState(false);
  const drag = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null);
  const lastCursorAt = useRef(Date.now());
  const prevMood = useRef(mood);

  useEffect(() => {
    document.body.classList.add("is-transparent");
    desktop?.setClickThrough(true);
  }, []);

  // eyes follow the cursor (desktop sends global cursor offsets; browser uses mousemove)
  useEffect(() => {
    if (!settings.eyeTracking) {
      setLook({ x: 0, y: 0 });
      return;
    }
    if (desktop) return desktop.onCursor((v) => {
      lastCursorAt.current = Date.now();
      setLook(v);
    });
    const on = (e: MouseEvent) => {
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight - settings.petSize * 0.6;
      lastCursorAt.current = Date.now();
      setLook({ x: Math.max(-1, Math.min(1, (e.clientX - cx) / 300)), y: Math.max(-1, Math.min(1, (e.clientY - cy) / 300)) });
    };
    window.addEventListener("mousemove", on);
    return () => window.removeEventListener("mousemove", on);
  }, [settings.eyeTracking, settings.petSize]);

  // When the desktop is quiet, let the bean slowly look around on its own.
  useEffect(() => {
    if (hover || !["idle", "sleeping", "offline"].includes(mood)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const directions = [
      { x: 0, y: 0 },
      { x: -0.55, y: 0.02 },
      { x: 0.5, y: -0.05 },
      { x: 0.02, y: -0.45 },
      { x: -0.02, y: 0.38 },
      { x: 0, y: 0 },
    ];
    const schedule = () => {
      timer = setTimeout(() => {
        if (cancelled) return;
        if (Date.now() - lastCursorAt.current > 3500) {
          setLook(directions[Math.floor(Math.random() * directions.length)]);
        }
        schedule();
      }, 1700 + Math.random() * 2600);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [mood, hover]);

  // briefly show the bubble when something important happens
  useEffect(() => {
    if (prevMood.current !== mood && (mood === "waiting_approval" || mood === "error" || mood === "done")) {
      setFlash(true);
      const t = setTimeout(() => setFlash(false), 5000);
      prevMood.current = mood;
      return () => clearTimeout(t);
    }
    prevMood.current = mood;
  }, [mood]);

  const finishing = working.length === 1 && turnTiming(working[0].lead)?.live;
  const headline = !connected
    ? { title: "还没连上 Kivo 节点", sub: "右键可以打开控制中心" }
    : approvals > 0
      ? { title: `${approvals} 项操作等你确认`, sub: "点我查看" }
      : working.length > 0
        ? { title: working.map((g) => g.meta.name).join("、") + (finishing ? " 正在收尾" : " 正在干活"), sub: working[0].lead?.currentStep ?? (totalTps ? `${fmtTps(totalTps)} tok/s` : "") }
        : mood === "sleeping"
          ? { title: "Zzz…", sub: "有活叫我" }
          : { title: "随时待命", sub: "单击打开，右键更多" };

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.screenX, y: e.screenY, moved: false, id: e.pointerId };
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.screenX - d.x;
    const dy = e.screenY - d.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    d.moved = true;
    d.x = e.screenX;
    d.y = e.screenY;
    desktop?.petDrag(dx, dy);
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) {
      if (desktop) desktop.petClick();
      else window.location.hash = "/popover";
    }
  };

  return (
    <div className="pet">
      {(hover || flash) && (
        <div className="pet-bubble">
          {headline.title}
          {headline.sub && <small>{headline.sub}</small>}
        </div>
      )}
      <div
        className="pet-hit"
        onMouseEnter={() => {
          setHover(true);
          desktop?.setClickThrough(false);
        }}
        onMouseLeave={() => {
          setHover(false);
          if (!drag.current) desktop?.setClickThrough(true);
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onContextMenu={(e) => {
          e.preventDefault();
          desktop?.petMenu();
        }}
      >
        <KivoAvatar mood={mood} size={settings.petSize} look={look} activity={petActivity} />
        {approvals > 0 && <span className="pet-badge">{approvals}</span>}
      </div>
    </div>
  );
}
