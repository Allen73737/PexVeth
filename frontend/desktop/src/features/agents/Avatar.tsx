import { BookOpen, Brain, CalendarDays, ChartLine, ChefHat, CodeXml, Compass, Dumbbell, Globe, Heart, Music, PenLine, ShieldCheck, Sparkles, type LucideIcon } from "lucide-react";
import type { Agent, AgentIcon } from "@pexveth/api-contracts";

export const AGENT_ICONS: Record<AgentIcon, LucideIcon> = {
  sparkles: Sparkles,
  brain: Brain,
  book: BookOpen,
  code: CodeXml,
  pen: PenLine,
  chart: ChartLine,
  compass: Compass,
  dumbbell: Dumbbell,
  chef: ChefHat,
  music: Music,
  globe: Globe,
  heart: Heart,
  calendar: CalendarDays,
  shield: ShieldCheck,
};

/** Decorative: the agent's name is always shown or announced next to it. */
export function AgentAvatar({ agent, size = 44 }: { agent: Pick<Agent, "icon" | "color">; size?: number }) {
  const Icon = AGENT_ICONS[agent.icon];
  return (
    <span className="agent-avatar" data-color={agent.color} style={{ width: size, height: size }} aria-hidden>
      <Icon size={Math.round(size * 0.48)} strokeWidth={1.8} />
    </span>
  );
}
