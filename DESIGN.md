---
name: teleward
description: Tele-ICU monitoring and telemedicine consultations.
---

<!-- SEED: established with the user before implementation; re-run /impeccable document once there's code to capture the actual tokens and components. -->
<!-- The visual world has not been chosen yet. Rules marked "proposed" are drafts to confirm or replace in /impeccable shape; the rest are confirmed requirements (ticket 19, PRODUCT.md). -->

# Design System: teleward

## Overview

teleward is a working tool for clinicians watching many patients at once, plus a public Directory and a patient booking flow. The interface has to read at a glance on a ward monitor at a distance and on a laptop up close. Proposed: video and vital signs carry the content, and the chrome around them stays quiet so that an Alert is the loudest thing on screen.

The visual world (palette, type pairing, form language) is chosen with `/impeccable shape` at the start of the UI slice. This seed records the confirmed invariants and marks drafts as proposed.

**The Signal Rule (proposed).** Saturated colour is reserved for state: Alert severity and video tile state. Navigation, surfaces, and decoration never use it.

**The Token Rule.** Every value comes from the tokens module (CSS custom properties). Status colours, motion, and z-layers are tokens too. No ad-hoc values in components.

## Colors

Palette strategy: neutral surfaces in light and dark themes, one accent for interactive elements, and a separate semantic status scale. Values: [to be resolved during implementation].

### Primary

Interactive accent for links, focus rings, and primary actions [to be resolved during implementation].

### Neutral

Surface, text, and border roles for light and dark themes, each pair at WCAG 2.2 AA contrast or better [to be resolved during implementation].

### Named Rules

**The Status Scale Rule.** These roles exist as tokens and never as one-off colours:

- Alert severity for vital-sign thresholds: normal, warning, critical.
- Video tile state: live, buffering, reconnecting, offline, focused.

**The Not-Colour-Alone Rule.** Every status also has a text label or a shape, so it reads in greyscale, in forced-colours mode, and for colour-blind users.

## Typography

Proposed: one family for the UI and tabular numerals for vital signs, so digits do not shift as values update. The pairing is [to be resolved during implementation]. The scale must keep vital-sign numbers legible from across a room on a ward monitor.

## Layout

The Monitoring grid adapts to the number of Beds and the viewport (proposed: container queries rather than fixed breakpoints). Focus enlarges one tile while the others stay live and visible. The public Directory is single-column on phones and must meet the Web Vitals budgets (LCP < 2.5 s, INP < 200 ms, CLS < 0.1). Media and late content reserve their space, so nothing shifts the layout.

## Elevation & Depth

Depth separates layers: page, panels, overlays such as dialogs and popovers, and Alert toasts above everything. Z-layers are named tokens [values to be resolved during implementation].

## Shapes

[to be resolved during implementation]

## Do's and Don'ts

### Do:

- Use the platform: `<dialog>`, the Popover API, View Transitions, and `:user-invalid` for form validation (see the Modern Web Guidance skill).
- Respect `prefers-reduced-motion`: Focus switches and Alert entry fall back to an instant change.
- Show "reconnecting" and "offline" states explicitly on a video tile.

### Don't:

- Don't show placeholder metrics, fake testimonials, or invented patient data. All Streams are synthetic.
- Don't animate layout properties in the grid (proposed); the video must never stutter because of chrome.
