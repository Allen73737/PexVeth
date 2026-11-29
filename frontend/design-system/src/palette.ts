/**
 * Token values for consumers that cannot read CSS variables (e.g. Monaco themes,
 * canvas charts). Must mirror tokens.css; verified by tokens.test.ts.
 */
export const palette = {
  dark: {
    bg: "#0b0b0b",
    surface1: "#121412",
    surface2: "#1a1d1a",
    surface3: "#242825",
    border: "#262a27",
    text: "#f5f5f0",
    text2: "#a4a9a2",
    text3: "#6b7069",
    accent: "#c5f36b",
    accentFg: "#c5f36b",
    danger: "#f06a6a",
    warning: "#e6c15a",
  },
  light: {
    bg: "#f5f5f0",
    surface1: "#eeeee8",
    surface2: "#ffffff",
    surface3: "#ffffff",
    border: "#deded6",
    text: "#0b0b0b",
    text2: "#4a4e48",
    text3: "#7c8079",
    accent: "#c5f36b",
    accentFg: "#4c7a12",
    danger: "#b3261e",
    warning: "#8a6a00",
  },
} as const;

export type ResolvedTheme = keyof typeof palette;
