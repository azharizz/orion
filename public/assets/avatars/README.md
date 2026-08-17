# Orion Lorelei profile portraits

These are the three served profile options for the Passport. They are vendored SVG snapshots from DiceBear's Lorelei API, so the demo does not need a remote request to display an avatar. The `sourceUrl` values in `src/fixtures/passportProfile.ts` intentionally match the exact API URLs below.

All three options use the Lorelei style, which is listed as CC0 1.0 on the official style page:

- `lorelei-girl.svg` — Nebula Navigator — `https://api.dicebear.com/10.x/lorelei/svg?seed=p7ss8su0` — [Lorelei style/license](https://www.dicebear.com/styles/lorelei/)
- `lorelei-boy.svg` — Star Mapper — `https://api.dicebear.com/10.x/lorelei/svg?seed=aeutprvz` — [Lorelei style/license](https://www.dicebear.com/styles/lorelei/)
- `lorelei-random.svg` — Dawn Seeker — `https://api.dicebear.com/10.x/lorelei/svg?seed=fctejvfp` — [Lorelei style/license](https://www.dicebear.com/styles/lorelei/)

DiceBear is deterministic for a given style, query parameters, and seed. The supplied URLs are the stable bases; the app adds a fresh seed suffix plus shared Lorelei hair/freckles variation parameters at runtime. Dawn Seeker intentionally has no `glassesProbability` override.

The Passport creates a fresh set when the browser page is fully refreshed and exposes a one-time client-side **Refresh portraits** action. The button refreshes all three options once and stays disabled until a full page reload. It keeps the generated seeds in page memory, persists only the allowlisted option ID, and falls back to these local SVG snapshots if the API request fails. Arbitrary URLs and uploaded photos remain out of scope for this synthetic demo.

DiceBear API: <https://api.dicebear.com/10.x/> · License overview: <https://www.dicebear.com/licenses/>
