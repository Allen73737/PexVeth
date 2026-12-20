import { useId } from "react";
import type { Agent } from "@pexveth/api-contracts";
import { AGENT_ICONS } from "./Avatar";

export type Mood = "idle" | "listening" | "thinking" | "speaking" | "working";

const MOUTH: Record<Mood, string> = {
  idle: "M42 62 Q50 69 58 62",
  listening: "M45 63 Q50 66 55 63",
  thinking: "M44 64 L55 62",
  speaking: "M42 60 Q50 74 58 60 Z",
  working: "M44 63 Q50 66 56 63",
};

/**
 * An agent as a living character: it breathes, blinks, looks around, and shows what it is doing.
 * All movement is CSS (styles/face.css), so reduced-motion settings apply. Decorative: the name is
 * always next to it.
 */
export function AgentFace({ agent, size = 64, mood = "idle" }: { agent: Pick<Agent, "icon" | "color">; size?: number; mood?: Mood }) {
  const Icon = AGENT_ICONS[agent.icon];
  const fill = useId();
  return (
    <span className="face" data-color={agent.color} data-mood={mood} style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 100 100" width="100%" height="100%">
        <defs>
          <radialGradient id={fill} cx="0.3" cy="0.2" r="0.95">
            <stop offset="0" className="face__light" />
            <stop offset="0.55" className="face__mid" />
            <stop offset="1" className="face__dark" />
          </radialGradient>
        </defs>
        <ellipse className="face__shadow" cx="50" cy="95" rx="24" ry="3.5" />
        <g className="face__feet">
          <rect x="35" y="83" width="11" height="9" rx="4.5" />
          <rect x="54" y="83" width="11" height="9" rx="4.5" />
        </g>
        <g className="face__body">
          <path className="face__stem" d="M50 22 V13" />
          <circle className="face__glow" cx="50" cy="10" r="9" />
          <circle className="face__bulb" cx="50" cy="10" r="4.5" />
          <rect x="17" y="21" width="66" height="65" rx="25" fill={`url(#${CSS.escape(fill)})`} />
          <g className="face__eyes">
            <g className="face__eye">
              <rect x="33" y="40" width="10" height="15" rx="5" />
              <circle cx="40" cy="44.5" r="2" />
            </g>
            <g className="face__eye">
              <rect x="57" y="40" width="10" height="15" rx="5" />
              <circle cx="64" cy="44.5" r="2" />
            </g>
          </g>
          <path className="face__mouth" d={MOUTH[mood]} />
          <circle className="face__hand face__hand--left" cx="15" cy="62" r="7" />
          <circle className="face__hand face__hand--right" cx="85" cy="62" r="7" />
        </g>
      </svg>
      <span className="face__badge">
        <Icon size={Math.max(8, Math.round(size * 0.125))} strokeWidth={2.2} />
      </span>
    </span>
  );
}
