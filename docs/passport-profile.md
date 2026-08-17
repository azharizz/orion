# Constellation Passport profile

The Passport now has two layers:

1. **Celebration card** — a learner-controlled, share-safe profile showing one of three served Lorelei portraits, completed learning stats, visited stars, topics, and deterministic milestones.
2. **Evidence history** — the existing teach-back takeaway, next mission, and private artifact receipt. It remains inspectable without being placed in the share card.

This separation matters. The project requirements reject public student profiles, leaderboards, permanent ability labels, and model-only judgments. The Passport celebrates concrete learning events; it does not claim intelligence, mastery, rank, or employability.

## What the profile shows

- Stars visited: completed learning events represented in the synthetic profile fixture.
- Topics explored: unique learning themes represented in the profile projection.
- Teach-backs: submitted explanations represented in the fixture.
- Links repaired: confirmed transfer/repair events only.
- Milestones: first teach-back, learner-confirmed gap, changed return path, and transfer repair.
- Constellation: visited stars are lit, the next deterministic learning event is highlighted, and locked future stars remain quiet.

The profile is deliberately not an XP meter, streak, leaderboard, random loot box, or ability score. A “next signal” is earned by a named learning action. There is no paid currency, chance-based learning outcome, duplicate collection, countdown pressure, or public comparison.

## Mock/backend boundary

The current frontend keeps the profile projection separate from the existing `Passport` artifact contract:

- `src/domain/passport.ts` owns profile, avatar, star, and milestone vocabulary.
- `src/fixtures/passportProfile.ts` supplies deterministic synthetic profile data and derives the repaired state from the current snapshot.
- `src/components/passport/LearnerPassport.tsx` owns the reusable full-page/overlay presentation, local portrait choice, redacted share copy, print/save affordance, and constellation text equivalent.
- `src/components/passport/learnerPassport.css` owns the profile surface and responsive/reduced-motion behavior.
- `public/assets/avatars/` vendors the served portrait templates for offline demo use.

A future backend can replace `mockPassportProfileFor(snapshot)` with a profile projection keyed by learner and event IDs. It should calculate counts from immutable events and exclude hypotheses, dismissed/forgotten gaps, duplicate events, raw responses, confidence, retrieval similarity, learner/session IDs, S3 keys, checksums, and internal MCP details from share output.

Portrait selection stores only the three allowlisted template IDs (`lorelei-girl`, `lorelei-boy`, or `lorelei-random`) under `orion.passport.avatar.v2`. Generated seeds stay in memory for the current page and are never persisted. It never stores an arbitrary URL or uploaded photo. A backend can later replace the local catalog with a consented media service without changing the card component.

## Share and save behavior

Sharing is explicit. The card starts private and the “Share card” action produces a short public summary through the Web Share API when available or the clipboard as a fallback. The share projection contains the learner display name, completed counts, and celebration sentence only. “Save / print” opens the browser print flow so the learner can save a PDF locally; the printed Passport includes the achievement card and constellation, while portrait controls, interactive star details, topic chips, and private Evidence history stay out of the paper artifact. Enable “Print backgrounds” if the browser offers it to preserve the dark galaxy sky; no artifact is uploaded by this action.

## Portrait sources and controlled variation

The Passport exposes exactly three local options, all from DiceBear's Lorelei style:

- **Nebula Navigator** (`lorelei-girl`) → [`lorelei-girl.svg`](../public/assets/avatars/lorelei-girl.svg), based on `https://api.dicebear.com/10.x/lorelei/svg?seed=p7ss8su0`.
- **Star Mapper** (`lorelei-boy`) → [`lorelei-boy.svg`](../public/assets/avatars/lorelei-boy.svg), based on `https://api.dicebear.com/10.x/lorelei/svg?seed=aeutprvz`.
- **Dawn Seeker** (`lorelei-random`) → [`lorelei-random.svg`](../public/assets/avatars/lorelei-random.svg), based on `https://api.dicebear.com/10.x/lorelei/svg?seed=fctejvfp`.

DiceBear is deterministic for a given style, query parameters, and seed. The supplied seeds remain the stable bases for the three options; the client appends a fresh page-scoped suffix and shared Lorelei variation parameters (`hairVariant` and a controlled `frecklesProbability`) to create distinct portraits without making Dawn Seeker a glasses-specific option.

Portraits are stable while the learner navigates or the Passport remounts within the current page. A full browser refresh creates a new set and resets the **Refresh portraits** button. That button can reroll all three portraits once per page; after use it stays disabled until the learner reloads the page. The selected option remains persisted, but generated seeds do not, so refresh can change the illustration while never changing learning progress or share privacy. The three provided seeds remain vendored locally as offline fallback snapshots; generated variants use DiceBear's HTTP API and fall back to the local snapshot if the request fails.

The exact source and license notes are also stored in [`public/assets/avatars/README.md`](../public/assets/avatars/README.md). They are illustrations, not real-person photos, which keeps this synthetic hackathon demo clear of consent and facial-data concerns.

## QA expectations

- The card is usable at 320px–1280px without horizontal overflow.
- Exactly three Lorelei avatar choices are keyboard-operable and expose selected state.
- The constellation has an interactive text list; color, glow, and position are not required to understand it.
- Reduced motion removes transitions without removing achievement information.
- Share output contains no private evidence or infrastructure identifiers.
- The old artifact receipt remains available under “Evidence history”.
