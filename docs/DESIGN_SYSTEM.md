# PexVeth Design System

Source of truth: `frontend/design-system/src/tokens.css`. Components:
`frontend/shared-ui/src`. This doc explains intent. The CSS is canonical.

**Character:** an engineering workstation. Dense, quiet, precise. Obsidian
surfaces separated by hairlines, not shadows. Acid lime is a *signal*, not a
decoration: if more than one or two things on a screen are lime, something
is wrong.

## Colour

All colours are CSS variables prefixed `--pv-`. Components use only semantic
tokens, never raw hex.

| Token | Dark | Light | Use |
|---|---|---|---|
| `--pv-bg` | `#0B0B0B` Obsidian | `#F5F5F0` Porcelain | App background |
| `--pv-surface-1` | `#121412` | `#EEEEE8` | Rails, sidebars |
| `--pv-surface-2` | `#1A1D1A` Graphite | `#FFFFFF` | Panels, inputs |
| `--pv-surface-3` | `#242825` Elevated | `#FFFFFF` | Menus, dialogs, popovers |
| `--pv-border` | `#262A27` | `#DEDED6` | Hairlines |
| `--pv-border-strong` | `#363B37` | `#C7C8BF` | Focusable outlines, dividers |
| `--pv-text` | `#F5F5F0` | `#0B0B0B` | Primary text |
| `--pv-text-2` | `#A4A9A2` | `#4A4E48` | Secondary text |
| `--pv-text-3` | `#8B9188` | `#676B65` | Muted, placeholders (AA on every surface) |
| `--pv-accent` | `#C5F36B` Acid lime | `#C5F36B` | Primary fill, active indicator |
| `--pv-on-accent` | `#0B0B0B` | `#0B0B0B` | Text on accent fill |
| `--pv-accent-fg` | `#C5F36B` | `#4A7611` | Accent used *as text/icon* (AA on every surface). Never use `--pv-accent` for text. |
| `--pv-accent-subtle` | lime @ 10% | lime @ 28% | Selected row background |
| `--pv-warning` | `#E6C15A` | `#856600` | Warnings |
| `--pv-danger` | `#F06A6A` | `#B3261E` | Destructive, errors |

Every text colour (`--pv-text`, `-2`, `-3`, `--pv-accent-fg`, `--pv-warning`, `--pv-danger`) meets
WCAG AA (4.5:1) on every surface in both themes. `src/app/a11y.test.tsx` reads `tokens.css` and
fails if a change breaks that.

Accessibility in the shell: a "Skip to workspace" link, the main region named after the current
workspace (changes are announced politely), and modal dialogs that focus their first control, keep
Tab inside, close on Escape and return focus to whatever opened them.

Banned: blue/cyan/violet "AI" gradients, terracotta, glassmorphism blur
panels, decorative drop shadows. Elevation is expressed by surface step +
border. The only shadow is `--pv-shadow-overlay`, for floating overlays.

## Typography

| Role | Family token | Stack |
|---|---|---|
| Brand / headings / workspace titles | `--pv-font-display` | Aeonik → Onest Variable → system-ui |
| Interface | `--pv-font-ui` | Onest Variable → Segoe UI Variable → system-ui |
| Code / terminal | `--pv-font-code` | Anka/Coder → Cascadia Mono → Consolas → monospace |

Licensing is covered in DECISIONS D-006. Only Onest is bundled today.

Scale (desktop-dense): `11 / 12 / 13 (base) / 14 / 16 / 20 / 28` px, as
tokens `--pv-text-xs … --pv-text-3xl`. Headings use display weight 500 with
−0.01em tracking. UI text uses weight 400/500. Never use more than three
sizes in one panel.

## Space, radius, motion

- Spacing: 4 px base. `--pv-space-1` (4) … `--pv-space-8` (32).
- Radius: `--pv-radius-sm` 4 (inputs, chips), `-md` 6 (buttons, rows),
  `-lg` 10 (dialogs). There are no pill-shaped buttons.
- Borders: 1 px hairlines everywhere.
- Motion: `--pv-dur-fast` 110 ms (hover), `--pv-dur` 170 ms (panels,
  dialogs), easing `cubic-bezier(.2,0,0,1)`. `prefers-reduced-motion`
  disables transforms.
- Focus: 2 px `--pv-accent` outline, offset 1 px, on `:focus-visible` only.

## Layout: the shell

```
┌ title bar (36) ──────────────────────────────── search ⌃K ─ ▭ ✕ ┐
│rail│ workspace sidebar │        workspace content       │ ctx  │
│ 52 │   (resizable)     │                                │panel │
├────┴───────────────────┴────────────────────────────────┴──────┤
└ status bar (24): backend · runtime · tasks ───────────── theme ┘
```

- **Rail** (52 px): the 8 products/areas. The active item shows a 2 px lime
  bar on its left edge plus a text-colour icon. Inactive icons use `--pv-text-3`.
- Chat, Studio and API each own their layout inside the content area. The
  shell only provides the frame.

## Components (shared-ui)

Implemented (M0): `Button` (primary / secondary / ghost / danger; sm / md),
`IconButton`, `Kbd`, `EmptyState`, `StatusDot`, `Dialog` (used by the
command palette), `Spinner`.
Planned (M1–M3): `Input`, `Select`, `Tabs`, `Tooltip`, `Menu`, `Toast`,
`ResizablePanel`, `VirtualList`, `Skeleton`.

Every interactive component needs default / hover / active / focus-visible /
disabled states, and every data view needs loading / empty / error states.
