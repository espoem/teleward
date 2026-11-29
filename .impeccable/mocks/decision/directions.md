# teleward signed-in shell: direction round (seed:aa407ef4e281b54b, mode operate)

Surface: the clinician's signed-in shell, with the Station view as its first screen. A tele-ICU clinician (an intensivist or ICU nurse at a remote hub, on a ward monitor or laptop, often on night shift) watches one Station of 8–16 Beds. Each Bed has live video and live vitals (HR, SpO2, NIBP or ABP, RR, Temp). Alerts arrive pushed over SSE. The clinician switches Focus to one Bed without a black frame and acknowledges Alerts. The menu is role-aware: doctor and nurse see Stations, Alerts, Patients and Schedule; a patient never reaches this shell. The UI language is cs/en. The status scale is mandatory: Alert severity critical/warning/advisory and tile state live/reconnecting/offline. Every state also carries a label or shape (Not-Colour-Alone Rule).

Mechanism in one sentence: video and vitals of every Bed in one view, with Alerts pushed rather than polled, so the clinician never misses one across a network blip.

Rut (kept out of the list): the bedside patient monitor (black screen, neon green/yellow/cyan waveforms), and its predictable opposite, a white SaaS dashboard with a blue accent and KPI cards.

## Grounded candidates, ordered by resonance

1. **ICU paper flowsheet**: hourly gridded columns, vitals plotted as dots and carets in red and blue ink, handwritten times. Ground: cream paper, red and blue ink, black rules.
2. **Hospital wayfinding signage**: colour-coded department stripes on floors and walls, big numerals, pictograms.
3. **Triage tags** (Manchester/START): tear-off colour strips with severity numbers.
4. **Medical journal data graphics** (Lancet/NEJM figure style, Tufte sparklines): fine rules, small multiples, onset markers.
5. **Specimen tube cap colour code** (lavender EDTA, gold SST, light-blue citrate, green heparin, grey fluoride): white rack, saturated caps, barcode labels.
6. **Pharmacopoeia pocket handbook**: dense type, tabbed thumb index.
7. **Isotype / public-information pictogram systems**: flat pictograms with a strict colour grammar.

## Card A (assigned: candidate 5): "Rack"

- **World:** the specimen tube rack seen from above. A cool white laboratory ground and a graphite shell rail. Each vital has a fixed cap colour used everywhere as its data series: HR lavender, SpO2 light blue, BP gold, RR green, Temp grey. Severity red and amber sit on top, and only where they carry meaning. Type is a condensed lab-label sans for names and codes, with tabular monospace figures for vitals.
- **Signature move:** the Station strip at the top of the shell is a rack. Each Bed is a round cap, drawn from above, filled with its worst state: a ring for a warning, a solid fill plus a "!" for critical, a hatched fill for offline. Clicking a cap moves Focus to that Bed. The grid below shows the tiles; the rack is the overview and the navigation in one.
- **First viewport:** a graphite left rail (Stations, Alerts with a count, Patients, Schedule, the user and role, Sign out); the rack strip; a 4×3 grid of Bed tiles (video, bed code "ICU-B 07", patient initials only, a vitals row in cap colours, a tile state label); an Alert drawer on the right with one critical Alert (SpO2 84 % for 2 min, onset marked on its sparkline). One tile is shown reconnecting.
- **Raises:**
  - _From the split-flap board:_ state changes restyle a tile in place, and the grid never reflows.
  - _From the lexicon:_ the header names the span in view ("Beds 1–12 of 14").
  - _From monochrome marketing:_ every Alert is paired with the trace that proves it.
- **Honest risk:** the cap colours could read as decoration unless the legend is learned in the first minute. Mitigation: the vitals row prints its labels.

## Card B (Impeccable's pick: candidate 1): "Flowsheet"

- **World:** the ICU paper flowsheet. Warm off-white ground (dark mode: deep blue-black "night chart" with chalk ink), fine black rules on an hourly column rhythm, vitals in red (HR, BP) and blue (SpO2, RR) ink. Type is a humanist sans for UI, small caps for column heads, tabular figures.
- **Signature move:** every tile and the Focus view share one time axis, the flowsheet's hourly columns. Vitals draw as flowsheet marks (a dot for HR, carets for BP systolic and diastolic), and an Alert's onset is a red vertical rule across every mark of that Bed.
- **First viewport:** a top bar (Station selector, a search for a Bed or patient, the Alert count, the user); a left list of Beds with their state; Focus on one Bed (large video plus a 6-hour flowsheet strip); the other Beds as a thumbnail column; an Alert banner.
- **Honest risk:** it is familiar. Clinicians know this paper, and the result sits close to a charting app; the distinctiveness rests on the shared time axis.

## Card C (challenger, competitive: star atlas, `notation-diagram-systems-star-atlas`): "Night Chart"

- **World, fused:** night-shift-first. A deep navy ground, chalk-white figures, amber annotations, and the Bed under attention ringed in night-vision red. Light mode is a pale chart paper. Light serif italic for Station names, small tabular figures for coordinates and vitals.
- **Signature move:** a Station overview where each Bed is a point whose diameter follows a fixed magnitude ramp of severity. Variable or unstable Beds wear rings. The "mythic figure" layer becomes an on-request overlay that groups Beds by attending clinician.
- **First viewport:** a left rail; the magnitude-ramp overview of all Beds top-left; a tile grid; the Alert list.
- **Verdict:** competitive. Its product clarity is strong (a severity hierarchy readable at a glance, a dark mode the night shift needs); audience identification is weak.
- **Honest risk:** the astronomy metaphor is foreign to clinicians.

## Declined (compact)

- **Monochrome product marketing:** declined on both axes. Card A keeps its discipline: claim paired with proof.
- **Zoo guide map:** declined. Kept: one region dominates each screen, which is Focus.
- **Lexicon:** declined. Kept: guide words name the span in view.
- **Split-flap board:** declined for the Station view (it is a fit for the waiting room). Kept: restyle in place, never reflow.
- **Doujin catalog:** competitive (its grid-to-ward-map link is a real need). It waits in the re-roll pool, because the hand is capped at three full cards.

## Canon (the standing exit)

The category standard, played straight: a neutral clinical dashboard (dark grey or white ground, one blue accent, a left nav, a tile grid, a right alert panel), at the craft level of the best hospital command-centre software.
