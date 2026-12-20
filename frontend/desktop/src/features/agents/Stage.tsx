import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { Agent } from "@pexveth/api-contracts";
import { AgentFace, type Mood } from "./Face";

/** What a character is doing with its body. "" is standing. */
export type Act = "" | "walk" | "hop" | "dance" | "nap" | "wave" | "fall" | "land" | "climb-left" | "climb-right";

/** One character: `x` from the left, `y` above the floor, speeds in pixels a second. */
export interface Body {
  x: number;
  y: number;
  vx: number;
  vy: number;
  act: Act;
  /** Seconds until it does something else. */
  left: number;
  held: boolean;
  /** Seconds until it greets someone again. */
  shy: number;
}

const GRAVITY = 1_500;

/** Moves one character on by `dt` seconds inside a stage with this much room. `roll` gives 0–1. */
export function step(b: Body, dt: number, room: { width: number; height: number }, roll: () => number, free = true): void {
  if (b.held) return;
  b.shy = Math.max(0, b.shy - dt);
  const inside = () => {
    if (b.x >= 0 && b.x <= room.width) return;
    b.x = Math.min(Math.max(b.x, 0), room.width);
    b.vx = b.x === 0 ? Math.abs(b.vx) : -Math.abs(b.vx);
  };
  if (b.y > 0 || b.vy > 0) {
    b.vy -= GRAVITY * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    inside();
    if (b.y > room.height) {
      b.y = room.height;
      b.vy = Math.min(0, b.vy);
    }
    if (b.y > 0) return;
    b.y = 0;
    if (b.vy < -300) {
      b.vy *= -0.4;
      b.vx *= 0.7;
    } else {
      Object.assign(b, { vx: 0, vy: 0, act: "land", left: 0.35 });
    }
    return;
  }
  if (!free) {
    Object.assign(b, { vx: 0, act: "", left: 0.4 });
    return;
  }
  b.left -= dt;
  if (b.act === "walk") {
    b.x += b.vx * dt;
    inside();
  }
  if (b.left > 0) return;
  const r = roll();
  const way = roll() < 0.5 ? -1 : 1;
  if (r < 0.58) Object.assign(b, { act: "walk", vx: way * (34 + roll() * 46), left: 2 + roll() * 5 });
  else if (r < 0.7) Object.assign(b, { act: "", vx: 0, left: 1 + roll() * 2 });
  else if (r < 0.82) Object.assign(b, { act: "hop", vx: way * 70, vy: 330 + roll() * 120 });
  else if (r < 0.94) Object.assign(b, { act: "dance", vx: 0, left: 3.2 });
  else Object.assign(b, { act: "nap", vx: 0, left: 6 });
}

/** Two characters that walk into each other stop and wave, then go their own ways. */
export function greet(a: Body, b: Body, near: number): void {
  if (a.act !== "walk" || b.act !== "walk" || a.shy || b.shy || Math.abs(a.x - b.x) > near) return;
  const [first, second] = a.x < b.x ? [a, b] : [b, a];
  if (first.vx <= 0 || second.vx >= 0) return;
  for (const c of [a, b]) Object.assign(c, { act: "wave", vx: 0, left: 1.6, shy: 12 });
}

const calm = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * A strip where agents live: they walk, hop, dance, nap and greet each other, and can be picked up
 * and thrown. Only decoration, so it is hidden from screen readers; everything it offers is also in
 * ordinary buttons. With reduced motion they stand still.
 */
export function Stage({ agents, size, mood = "idle", className = "" }: { agents: Agent[]; size: number; mood?: Mood; className?: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const bodies = useRef(new Map<string, Body>());
  const grab = useRef<{ id: string; dx: number; dy: number; moved: number; at: number; x: number; y: number; vx: number; vy: number } | null>(null);
  const [said, setSaid] = useState<{ id: string; text: string } | null>(null);
  const ids = agents.map((a) => a.id).join();
  // It may pace while it thinks, but stands still to listen, talk or work.
  const free = mood === "idle" || mood === "thinking";
  const freeNow = useRef(free);
  freeNow.current = free;

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const list = ids.split(",").filter(Boolean);
    const room = () => ({ width: Math.max(0, el.clientWidth - size), height: Math.max(0, el.clientHeight - size) });
    for (const id of bodies.current.keys()) if (!list.includes(id)) bodies.current.delete(id);
    list.forEach((id, i) => {
      if (!bodies.current.has(id)) {
        bodies.current.set(id, { x: (room().width * (i + 1)) / (list.length + 1), y: 0, vx: 0, vy: 0, act: "", left: Math.random() * 1.5, held: false, shy: 0 });
      }
    });
    const draw = () => {
      for (const [id, b] of bodies.current) {
        const node = nodes.current.get(id);
        if (!node) continue;
        node.style.transform = `translate3d(${b.x.toFixed(1)}px, ${(-b.y).toFixed(1)}px, 0)`;
        const act = b.held || b.y > 0 ? (b.act === "hop" ? "hop" : "fall") : b.act;
        if (node.dataset.act !== act) node.dataset.act = act;
        const walk = b.act === "walk" ? String(Math.sign(b.vx)) : "0";
        if (node.dataset.walk !== walk) node.dataset.walk = walk;
      }
    };
    draw();
    if (calm()) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      // After a pause (hidden window), carry on from here instead of jumping.
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const all = [...bodies.current.values()];
      const space = room();
      for (const b of all) step(b, dt, space, Math.random, freeNow.current);
      all.forEach((a, i) => all.slice(i + 1).forEach((b) => greet(a, b, size)));
      draw();
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [ids, size]);

  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 3_500);
    return () => clearTimeout(t);
  }, [said]);

  const place = (e: PointerEvent) => {
    const box = stage.current!.getBoundingClientRect();
    return { x: e.clientX - box.left, y: box.bottom - e.clientY };
  };
  const pick = (e: PointerEvent<HTMLDivElement>, id: string) => {
    const b = bodies.current.get(id);
    if (!b || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = place(e);
    b.held = true;
    grab.current = { id, dx: p.x - b.x, dy: p.y - b.y, moved: 0, at: e.timeStamp, ...p, vx: 0, vy: 0 };
  };
  const move = (e: PointerEvent) => {
    const g = grab.current;
    const b = g && bodies.current.get(g.id);
    if (!g || !b) return;
    const p = place(e);
    const dt = Math.max(1, e.timeStamp - g.at) / 1000;
    // Smoothed, so one jittery event at the end doesn't decide the throw.
    g.vx = g.vx * 0.5 + ((p.x - g.x) / dt) * 0.5;
    g.vy = g.vy * 0.5 + ((p.y - g.y) / dt) * 0.5;
    g.moved += Math.abs(p.x - g.x) + Math.abs(p.y - g.y);
    Object.assign(g, p, { at: e.timeStamp });
    if (g.moved < 5) return;
    b.x = p.x - g.dx;
    b.y = Math.max(0, p.y - g.dy);
    b.act = "fall";
    const node = nodes.current.get(g.id);
    if (calm() && node) node.style.transform = `translate3d(${b.x}px, 0, 0)`;
  };
  const drop = (e: PointerEvent) => {
    const g = grab.current;
    const b = g && bodies.current.get(g.id);
    grab.current = null;
    if (!g || !b) return;
    b.held = false;
    if (g.moved >= 5) {
      // Held still before letting go: it just drops.
      const still = e.timeStamp - g.at > 80;
      const limit = (v: number) => Math.max(-1_100, Math.min(1_100, still ? 0 : v));
      Object.assign(b, { vx: limit(g.vx), vy: limit(g.vy), act: "fall", left: 0 });
      return;
    }
    Object.assign(b, { act: "hop", vx: 0, vy: 380 });
    const agent = agents.find((a) => a.id === g.id);
    const lines = agent ? [`Hi, I'm ${agent.name}!`, ...agent.starters] : [];
    setSaid({ id: g.id, text: lines[Math.floor(Math.random() * lines.length)] ?? "Hi!" });
  };

  return (
    <div ref={stage} className={`stage ${className}`} aria-hidden>
      {agents.map((a) => (
        <div
          key={a.id}
          ref={(node) => {
            if (node) nodes.current.set(a.id, node);
            else nodes.current.delete(a.id);
          }}
          className="stage__agent"
          style={{ width: size }}
          data-act=""
          data-walk="0"
          onPointerDown={(e) => pick(e, a.id)}
          onPointerMove={move}
          onPointerUp={drop}
          onPointerCancel={drop}
        >
          {said?.id === a.id && <span className="stage__bubble">{said.text}</span>}
          <AgentFace agent={a} size={size} mood={mood} />
        </div>
      ))}
    </div>
  );
}
