---
name: teleward
description: Tele-ICU monitoring and telemedicine consultations, drawn as a specimen tube rack.
colors:
  ground: '#f4f7fa'
  surface: '#ffffff'
  line: '#c9d4de'
  line-strong: '#6b7885'
  ink: '#12202b'
  ink-2: '#44566a'
  rail: '#1f262d'
  rail-ink: '#e6ecf1'
  rail-ink-2: '#a9b6c2'
  rail-line: '#36424d'
  video: '#0e1419'
  video-line: '#2a3640'
  focus: '#12202b'
  selection: '#1f262d'
  on-selection: '#ffffff'
  hatch: '#c9d4de'
  video-ink: '#b7c3ce'
  action: '#1f262d'
  on-action: '#ffffff'
  action-hover: '#36424d'
  severity-critical-fill: '#b4141b'
  severity-critical-on-fill: '#ffffff'
  severity-critical-ink: '#b4141b'
  severity-critical-tint: '#fdecec'
  severity-warning-fill: '#e8a317'
  severity-warning-on-fill: '#2a1b00'
  severity-warning-ink: '#7a4e00'
  severity-warning-tint: '#fff3d1'
  severity-advisory-fill: '#44566a'
  severity-advisory-on-fill: '#ffffff'
  severity-advisory-ink: '#44566a'
  severity-advisory-tint: '#e8eef3'
  severity-normal-fill: '#1f6b42'
  severity-normal-on-fill: '#ffffff'
  severity-normal-ink: '#1f6b42'
  severity-normal-tint: '#eaf5ee'
  vital-hr: '#7b61c9'
  vital-spo2: '#2b87c9'
  vital-bp: '#b8860b'
  vital-rr: '#2e8b57'
  vital-temp: '#6b7885'
  state-live: '#2e8b57'
  state-reconnecting: '#1f7a8c'
  state-offline: '#6b7885'
typography:
  headline:
    fontFamily: 'Barlow Condensed, Arial Narrow, sans-serif-condensed, sans-serif'
    fontSize: '1.5rem'
    fontWeight: 600
    lineHeight: 1.15
  subhead:
    fontFamily: 'Barlow Condensed, Arial Narrow, sans-serif-condensed, sans-serif'
    fontSize: '1.125rem'
    fontWeight: 600
    lineHeight: 1.15
  body:
    fontFamily: 'Barlow, system-ui, -apple-system, Segoe UI, sans-serif'
    fontSize: '0.9375rem'
    fontWeight: 400
    lineHeight: 1.4
  label:
    fontFamily: 'Barlow Condensed, Arial Narrow, sans-serif-condensed, sans-serif'
    fontSize: '0.8125rem'
    fontWeight: 600
    letterSpacing: '0.06em'
  figure:
    fontFamily: 'IBM Plex Mono, ui-monospace, SF Mono, Menlo, Consolas, monospace'
    fontSize: '1.5rem'
    fontWeight: 600
    fontVariantNumeric: 'tabular-nums'
rounded:
  sm: '4px'
  md: '8px'
  round: '999px'
spacing:
  1: '4px'
  2: '8px'
  3: '12px'
  4: '16px'
  5: '24px'
  6: '32px'
  7: '48px'
components:
  button-primary:
    backgroundColor: '{colors.action}'
    textColor: '{colors.on-action}'
    rounded: '{rounded.sm}'
    padding: '8px 16px'
    height: '40px'
  button-primary-hover:
    backgroundColor: '{colors.action-hover}'
  button-secondary:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.ink}'
    rounded: '{rounded.sm}'
    padding: '8px 16px'
    height: '40px'
  rail-item:
    backgroundColor: '{colors.rail}'
    textColor: '{colors.rail-ink-2}'
    rounded: '{rounded.sm}'
    padding: '8px 12px'
    height: '40px'
  rail-item-current:
    backgroundColor: '{colors.rail-line}'
    textColor: '{colors.rail-ink}'
  severity-critical:
    backgroundColor: '{colors.severity-critical-fill}'
    textColor: '{colors.severity-critical-on-fill}'
    rounded: '{rounded.sm}'
    padding: '4px 8px'
  severity-warning:
    backgroundColor: '{colors.severity-warning-fill}'
    textColor: '{colors.severity-warning-on-fill}'
    rounded: '{rounded.sm}'
    padding: '4px 8px'
  severity-advisory:
    backgroundColor: '{colors.severity-advisory-fill}'
    textColor: '{colors.severity-advisory-on-fill}'
    rounded: '{rounded.sm}'
    padding: '4px 8px'
  severity-normal:
    backgroundColor: '{colors.severity-normal-fill}'
    textColor: '{colors.severity-normal-on-fill}'
    rounded: '{rounded.sm}'
    padding: '4px 8px'
  panel:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.ink}'
    rounded: '{rounded.md}'
    padding: '16px'
---

# Design System: teleward

## Overview

**Creative North Star:** "The Specimen Rack"

A laboratory rack seen from above: a cool white ground, a graphite shell down the left edge, and a row of round caps that each carry one fixed colour. teleward is a tool for clinicians who watch many Beds at once on a ward monitor or a laptop, often at night, so the chrome stays quiet and the one loud thing on screen is a state. The Station strip is the rack: one cap per Bed, filled with its worst state, and a click moves Focus to that Bed. The rack is the overview and the navigation in one.

The system is operational, not decorative. Saturated colour appears only where it carries meaning (Alert severity, tile state, a vital's series marker), and every such colour comes with a shape and a text label. Dark mode is a first-class night-shift theme, not an inversion: the same roles, re-tuned to the same contrast.

The visual world was chosen by a blind council (Rack 96, Flowsheet 91, Night Chart 86; `log/prototypes.md`, "08 visual world"). The tokens module keeps it swappable.

## V1-B Direction: Focus-First Night Desk

User selection on the 5-variant and V1 iteration councils chose **V1-B (Focus-First Night Desk)** for Teleward's night-shift tele-ICU ergonomics:

- **Night-desk dark-first palette:** Deep blue-black ground (`#0b1015`) and low-glare slate panels (`#121a22`) in dark theme, paired with `light-dark()` equivalents in `apps/web/app/styles/tokens.css` so both light and dark themes pass WCAG 2.2 AA contrast (`tokens.test.ts`).
- **Focus-First Ward Layout (PR-S5):** A single prominent 720p Focus stage above a calm horizontal 360p Bed dock, with zero permanent sidebars (slide-over drawer for Alerts, WaitingRoom, and FHIR R4 Observations).
- **Critical-Alert Visibility Invariant:** Unacknowledged **Critical** alerts must always surface a persistent, non-hiding top-strip indicator or banner even when the slide-over drawer is closed, using WCAG AA contrast and a Not-Colour-Alone shape (triangle) plus text label.
- **Calm Entry & Public Directory (PR #1):** The sign-in surface (`routes/home.tsx`) and bilingual public Directory (`routes/directory/index.tsx`, `routes/directory/detail.tsx`) share the same quiet hierarchy, with local-dev role onboarding hints strictly gated behind `import.meta.env.DEV`.

**Key Characteristics:**

- One graphite shell (the rail) in both themes; the page around it is cool white or deep blue-black.
- Primary actions are graphite, never blue. No accent hue exists outside the status scales.
- Condensed lab-label type for names and codes, tabular monospace for figures.
- Shape plus label for every status; colour is the third signal.

## Colors

Cool laboratory neutrals, a graphite rail, and three status scales. Light values are shown; each token is one `light-dark()` pair in `apps/web/app/styles/tokens.css`, and `tokens.test.ts` proves WCAG 2.2 AA for every pair in both themes.

### Primary

- **Graphite** (`action`, #1f262d): the primary action fill and the rail. In dark mode the action inverts to chalk (#e6ecf1) so the button stays the brightest control. Accent for selection and `accent-color` too.

### Neutral

- **Cool Lab White** (`ground`, #f4f7fa) and **Rack White** (`surface`, #ffffff): the page and its panels. Dark: #0f161c and #17202a.
- **Bench Ink** (`ink`, #12202b) and **Slate** (`ink-2`, #44566a): primary and secondary text.
- **Hairline** (`line`, #c9d4de): decorative dividers only. **Control Edge** (`line-strong`, #6b7885): boundaries that must be seen (3:1).
- **Rail graphite** (`rail`, `rail-ink`, `rail-ink-2`, `rail-line`): the shell. **Video Well** (`video`, #0e1419): the camera frame, dark in both themes so overlay text keeps one contrast.

### Alert severity

- **Critical** (`severity-critical-fill`, #b4141b; tint `severity-critical-tint`): a triangle and the word. Solid fill.
- **Warning** (`severity-warning-fill`, #e8a317; text and border `severity-warning-ink`, #7a4e00): a diamond and the word. The amber fill never carries text on white and is never a border.
- **Advisory** (`severity-advisory-fill`, #44566a): a square and the word.
- **Normal** (`severity-normal-fill`, #1f6b42): a circle and the word.

### Tile state

- **Live** (`state-live`, #2e8b57): a filled dot. **Reconnecting** (`state-reconnecting`, #1f7a8c): a dashed ring. **Offline** (`state-offline`, #6b7885): a hatched square. Stale tiles are never dimmed with opacity; the label and the hatch carry the state.

### Vital series

- **HR** lavender (#7b61c9), **SpO2** light blue (#2b87c9), **BP** gold (#b8860b), **RR** green (#2e8b57), **Temp** grey (#6b7885). Markers, rings and swatches only. They never colour text: the light-mode gold fails as text.

### Named Rules

**The Signal Rule.** Saturated colour is reserved for state: Alert severity, tile state, and vital series markers. Navigation, surfaces and actions never use it.

**The Not-Colour-Alone Rule.** Every status has a shape and a text label. It reads in greyscale, in forced-colours mode and for colour-blind users.

**The Graphite Rule.** The primary action is graphite (chalk in dark mode). A blue accent is the SaaS default and is refused.

**The Marker Rule.** Series colours mark, they do not speak. Text is always ink.

## Typography

**Label and display font:** Barlow Condensed (600, 700), with Arial Narrow and the platform condensed face as fallbacks.
**UI font:** Barlow (400, 500, 600), with the platform UI face as fallback.
**Figure font:** IBM Plex Mono (500, 600), with the platform monospace as fallback.

**Character:** a condensed lab-label voice for names and codes, a calm humanist sans for sentences, and tabular mono so digits do not shift as vitals update. All three are self-hosted (OFL-1.1, no font CDN at runtime) with Latin and Latin Extended subsets, which cover Czech.

### Hierarchy

- **Headline** (600, 1.5rem, 1.15): the page title (`h1`).
- **Subhead** (600, 1.125rem, 1.15): panel and section titles (`h2`), the rail brand (700).
- **Body** (400, 0.9375rem, 1.4): sentences. Measure capped at 70ch.
- **Label** (600, 0.8125rem, 0.06em, uppercase): status marks and group captions.
- **Figure** (mono 600, tabular numerals via `font-variant-numeric`): the Alerts count today, vital values in the monitoring slices, so digits do not shift.

### Type rules

**The Tabular Rule.** Numbers that update in place are set in the figure face with tabular numerals. Nothing jitters.

## Layout

A fixed 13rem rail on the left and one page region. The Station view puts the rack strip above a tile grid, and later slices add an Alert drawer on the right. Spacing is a seven-step scale (4, 8, 12, 16, 24, 32, 48 px). Under 48rem the rail becomes a block above the page and its menu a two-column grid; nothing scrolls sideways at 390 px. Pointer targets are at least 2.5rem. State changes restyle a tile in place and never reflow the grid.

## Elevation & Depth

Tonal layering, not shadows: ground, then white panels with a hairline border, then the graphite rail. One soft shadow (`--shadow-raised`) is reserved for a hovered tile and overlays. Layers are named tokens in rising order: base 0, raised 10, rail 20, drawer 30, overlay 40, toast 50.

### Depth rules

**The Flat-By-Default Rule.** Surfaces are flat at rest. Depth appears only as a response to state.

## Shapes

Three radii: 4px (controls, badges), 8px (panels, tiles), and round (caps, count badges, dots). Status shapes are drawn with `clip-path` and borders, so they scale with the text: triangle for critical, diamond for warning, square for advisory, dot, dashed ring and hatched square for tile state. Borders are 1px; a state border is 2px.

## Components

### Buttons

- **Shape:** gently squared (4px), 40px minimum height.
- **Primary:** graphite fill, white label, 600 weight. Dark mode: chalk fill, near-black label.
- **Secondary:** surface fill, ink label, control-edge border.
- **Hover / Focus:** the border or fill steps one tone (120ms colour transition, kept under reduced motion). Focus is a 3px ink ring with a 2px gap; on the rail it is rail ink.

### Navigation

- **Style:** the graphite rail lists Stations, Alerts (with a critical count badge when above zero), Patients and Schedule for doctors and nurses. The open page is chalk text on a lifted graphite fill with a 1px outline. Entries without a page yet are marked unavailable in text, not hidden. A patient never sees the rail.

### Status marks

- **Severity badge:** fill, matching label colour, shape, uppercase condensed word.
- **Tile state mark:** shape in the state colour, word in ink.

### Notice

- **Style:** a warning-tinted panel with a 2px warning-ink border, used for the patient no-access state: it explains and offers only Sign out.

## Do's and Don'ts

### Do:

- **Do** take every value from `tokens.css`. `shell.test.ts` fails on a literal colour, length or duration elsewhere.
- **Do** pair every status colour with a shape and a label.
- **Do** use the platform: `color-scheme` and `light-dark()` for themes, `<dialog>` and the Popover API for overlays, `:user-invalid` for forms.
- **Do** keep `data-theme="light"` or `"dark"` on `<html>` as the only manual theme switch.
- **Do** show "reconnecting" and "offline" explicitly on a tile.
- **Do** respect `prefers-reduced-motion`: movement and emphasis durations go to 0s, colour changes stay.

### Don't:

- **Don't** use a blue accent or a blue primary action.
- **Don't** colour text with a vital series colour.
- **Don't** dim stale tiles with opacity; use the label and the hatch.
- **Don't** show placeholder metrics, testimonials or invented patient data. All Streams are synthetic.
- **Don't** animate layout properties in the grid; video must never stutter because of chrome.
- **Don't** load fonts from a third-party CDN.
