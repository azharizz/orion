# Accessibility notes

The product workspace uses a persistent full-screen Memory Constellation with explicit controls and URL-driven overlays rather than the reference page's fixed viewport carousel or several competing page shells.

## Current behavior

- A skip link, landmarks, ordered headings, an accessible workspace navigation, labels, fieldsets, status announcements, and keyboard-operable buttons are present.
- Focus-visible outlines use a signal-pale token on dark surfaces and a dark ink token on paper/sage surfaces; controls are sized for touch.
- Confidence is a labeled radio group, not a color-only control.
- The semantic galaxy is an interactive XYFlow view. Its custom node roots and relationship controls have accessible names containing kind, label, state, and available actions; `Graph in words` exposes the same objects and edges in ordinary HTML.
- `Graph in words` is a synchronized HTML equivalent: select any node with a button, read its detail/state/source/actions, and read every labeled relationship in an ordered list. Understanding does not require position, color, hover, drag, canvas, or motion.
- Mission Galaxy / Quest Orbit cards expose `Available` or `Locked` as text and explain locked prerequisites. Twin Galaxies provides an ordered memory-present/memory-deleted comparison in ordinary page content.
- Missing-Link Forge uses native checkboxes, a labeled relationship select, and a labeled explanation textarea. It is bounded to the returned evidence objects, announces validation errors, and saves an editable hypothesis without requiring drag-and-drop or activating retrieval.
- Evidence, Passport, memory, and counterfactual diagrams have text equivalents or are marked decorative.
- Replay, mock, live, hypothesis, confirmed, repaired, dismissed, forgotten, and artifact-failure disclosures are textual and are never conveyed by color, position, or motion alone.
- Reduced motion is supported through `prefers-reduced-motion: reduce`; nonessential visual motion is not required to understand a state.
- Voice is optional and never removes the typed path. The `Use voice` action is keyboard reachable, status changes are announced with live text/`aria-busy`, and the final transcript is placed in the existing editable teach-back field. Permission denial, unsupported browsers, recognition failure, no-speech, retry, clear, and `Type instead` preserve typed input.
- Voice status does not rely on a waveform or microphone color. The visible privacy disclosure explains that client Whisper runs locally, raw audio stays in the browser, and only editable text is submitted to Orion. Browser SpeechRecognition remains a future/manual adapter.
- Auto-advance and global wheel interception from the static reference are not used in the learning workspace.

## Automated checks

From `orion-prep/`:

```bash
npm run typecheck
npm run test
npm run lint
npm run build
node src/adapters/speech/clientWhisper/whisper.worker.bundle-check.mjs
git diff --check
```

`npm run test` covers the named workspace navigation, route-focus announcement, primary mock journey, retrieval boundary, semantic constellation model/renderer, speech adapter and voice fallback, and an axe WCAG A/AA shell audit. The jsdom axe run does not replace visual contrast review of canvas/SVG decoration. `npm run lint` also runs the no-`useEffect` guard and seven responsive/accessibility UI contract assertions.

## Browser QA

Run the app with `npm run dev -- --host 127.0.0.1` and use the in-app Browser at `320`, `360`, `768`, `1024`, and `1280` CSS pixels. Check:

- `/app?mode=mock&reset=1` for the baseline semantic galaxy, Graph in words, and Quest Orbit;
- `/app?mode=mock&reset=1&panel=mission` for the typed-first composer and optional voice disclosure;
- `/app?mode=replay&scenario=memory-present&panel=return` for the retrieval graph, provenance, and adapted mission;
- `/app?mode=replay&scenario=counterfactual&panel=counterfactual` for the same-seed comparison.

The former `/app/mission`, `/app/review`, `/app/return`, `/app/passport`, `/app/memory`, and `/app/counterfactual` paths remain deep-link aliases. They redirect to `/app?panel=...`; the graph stays mounted and the matching overlay opens.

At every width, verify no visible element crosses the viewport, `document.documentElement.scrollWidth` and `document.body.scrollWidth` do not exceed the viewport, primary actions remain reachable, long IDs wrap, and graph relationships remain readable in the text equivalent. The current pass found no visible horizontal overflow at any of the five widths; the only negative-position element is the intentionally clipped `sr-only` route announcement. Repeat keyboard-only navigation, focus visibility, reduced-motion behavior, and screen-reader status announcements before a public release. A 200% zoom pass and an accessibility audit should be run on the target browser as well.
