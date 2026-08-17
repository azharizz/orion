import { Award, Check, Download, FileText, Link2, LockKeyhole, RefreshCw, Share2, Sparkles, Star, Trash2 } from "lucide-react";
import { useState, useSyncExternalStore, type CSSProperties } from "react";
import type { PassportAvatarId, PassportProfile, PassportStar } from "../../domain/passport";
import type { Passport } from "../../domain/types";
import { ProcessingButton } from "../ui/ProcessingButton";
import "./learnerPassport.css";

const AVATAR_STORAGE_KEY = "orion.passport.avatar.v2";
const RANDOM_SEED_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

interface AvatarSelectionState {
  selectedAvatarId: PassportAvatarId;
  seeds: Partial<Record<PassportAvatarId, string>>;
}

interface PageAvatarSeeds {
  catalogKey: string;
  seeds: Partial<Record<PassportAvatarId, string>>;
}

let pageAvatarSeeds: PageAvatarSeeds | undefined;
let avatarRefreshUsed = false;
const avatarRefreshListeners = new Set<() => void>();

function subscribeToAvatarRefresh(listener: () => void) {
  avatarRefreshListeners.add(listener);
  return () => avatarRefreshListeners.delete(listener);
}

function getAvatarRefreshSnapshot() {
  return avatarRefreshUsed;
}

function getAvatarRefreshServerSnapshot() {
  return false;
}

function markAvatarRefreshUsed() {
  if (avatarRefreshUsed) return;
  avatarRefreshUsed = true;
  avatarRefreshListeners.forEach((listener) => listener());
}

function sourceSeed(sourceUrl: string, fallback: string): string {
  try {
    return new URL(sourceUrl).searchParams.get("seed") ?? fallback;
  } catch {
    return fallback;
  }
}

function avatarCatalogKey(profile: PassportProfile): string {
  return profile.avatarOptions.map((option) => `${option.id}:${option.sourceUrl}`).join("|");
}

function createRandomSeed(): string {
  const bytes = new Uint8Array(10);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => RANDOM_SEED_ALPHABET[byte % RANDOM_SEED_ALPHABET.length]).join("");
  }
  return Array.from({ length: 10 }, () => RANDOM_SEED_ALPHABET[Math.floor(Math.random() * RANDOM_SEED_ALPHABET.length)]).join("");
}

function createAvatarSeeds(profile: PassportProfile): Partial<Record<PassportAvatarId, string>> {
  return profile.avatarOptions.reduce<Partial<Record<PassportAvatarId, string>>>((seeds, option) => {
    // Keep each supplied DiceBear seed recognizable while adding a fresh page-scoped suffix.
    seeds[option.id] = `${sourceSeed(option.sourceUrl, option.id)}-${createRandomSeed()}`;
    return seeds;
  }, {});
}

function getPageAvatarSeeds(profile: PassportProfile): Partial<Record<PassportAvatarId, string>> {
  const catalogKey = avatarCatalogKey(profile);
  if (!pageAvatarSeeds || pageAvatarSeeds.catalogKey !== catalogKey) {
    pageAvatarSeeds = { catalogKey, seeds: createAvatarSeeds(profile) };
  }
  return { ...pageAvatarSeeds.seeds };
}

function defaultAvatarState(profile: PassportProfile): AvatarSelectionState {
  return {
    selectedAvatarId: profile.selectedAvatarId,
    seeds: getPageAvatarSeeds(profile),
  };
}

function readAvatarState(profile: PassportProfile): AvatarSelectionState {
  const fallback = defaultAvatarState(profile);
  try {
    const raw = window.localStorage.getItem(AVATAR_STORAGE_KEY);
    if (!raw) return fallback;
    const stored = JSON.parse(raw) as { selectedAvatarId?: unknown };
    const selectedAvatarId = profile.avatarOptions.some((option) => option.id === stored.selectedAvatarId)
      ? stored.selectedAvatarId as PassportAvatarId
      : fallback.selectedAvatarId;
    return { selectedAvatarId, seeds: fallback.seeds };
  } catch {
    // Private browsing and storage-blocked browsers use the fixture default.
  }
  return fallback;
}

function persistAvatarState(state: AvatarSelectionState) {
  try {
    window.localStorage.setItem(AVATAR_STORAGE_KEY, JSON.stringify({ selectedAvatarId: state.selectedAvatarId }));
  } catch {
    // Selecting a portrait still works for this session when storage is unavailable.
  }
}

function avatarSource(option: PassportProfile["avatarOptions"][number], seed: string): string {
  const originalSeed = sourceSeed(option.sourceUrl, option.id);
  if (seed === originalSeed) return option.src;
  try {
    const url = new URL(option.sourceUrl);
    url.searchParams.set("seed", seed);
    for (const [key, value] of Object.entries(option.variationParams ?? {})) {
      url.searchParams.delete(key);
      for (const item of Array.isArray(value) ? value : [value]) {
        url.searchParams.append(key, item);
      }
    }
    return url.toString();
  } catch {
    return option.src;
  }
}

function shareCopy(profile: PassportProfile): string {
  if (profile.source === "illustrative-replay") {
    if (profile.stats.teachBacks === 0) return "Illustrative Orion replay: this Passport is a fixture preview, not a real learner record.";
    return `Illustrative Orion replay: ${profile.stats.topicsExplored} topic${profile.stats.topicsExplored === 1 ? "" : "s"}, ${profile.stats.starsVisited} recorded learning star${profile.stats.starsVisited === 1 ? "" : "s"}, and ${profile.stats.connectionsRepaired} repaired explanation link${profile.stats.connectionsRepaired === 1 ? "" : "s"}. ${profile.shareDescription}`;
  }
  if (profile.stats.teachBacks === 0) return "My Orion Passport is ready for its first learning star.";
  return `${profile.displayName} explored ${profile.stats.topicsExplored} topics, visited ${profile.stats.starsVisited} learning stars, and repaired ${profile.stats.connectionsRepaired} explanation link${profile.stats.connectionsRepaired === 1 ? "" : "s"} in Orion. ${profile.shareDescription}`;
}

interface LearnerPassportProps {
  passport?: Passport;
  profile: PassportProfile;
  compact?: boolean;
  onOpenMission?: () => void;
  onReset?: () => Promise<void> | void;
}

function statusLabel(star: PassportStar["state"]): string {
  if (star === "visited") return "visited";
  if (star === "next") return "next signal";
  return "waiting";
}

function PassportConstellation({ profile }: { profile: PassportProfile }) {
  const firstStar = profile.stars.find((star) => star.state !== "locked") ?? profile.stars[0];
  const [selectedStarId, setSelectedStarId] = useState(firstStar?.id);
  const selectedStar = profile.stars.find((star) => star.id === selectedStarId) ?? firstStar;
  const links = profile.stars.slice(1).map((star, index) => ({ from: profile.stars[index], to: star }));
  const constellationLabel = profile.source === "illustrative-replay" ? "Illustrative replay learning stars" : "Your visited learning stars";
  const constellationHelp = profile.source === "illustrative-replay"
    ? "Illustrative replay only. These counts mirror the recorded fixture workflow and are not a real learner's completed events."
    : profile.stats.starsVisited === 0
      ? "No stars lit yet. Complete a teach-back to light the first one."
      : "Every lit star maps to a recorded workflow event or repaired memory state in this learner snapshot. The next signal is a clear invitation, not a random reward.";

  return (
    <div className="passport-constellation" aria-describedby="passport-constellation-help">
      <div className="passport-constellation__sky" role="group" aria-label={constellationLabel}>
        {profile.stars.length === 0 ? <div className="passport-constellation__empty"><Sparkles aria-hidden="true" size={22} /><strong>No stars lit yet</strong><span>Complete a teach-back to light the first one.</span></div> : <><svg aria-hidden="true" className="passport-constellation__lines" preserveAspectRatio="none" viewBox="0 0 100 100">
          {links.map(({ from, to }) => from && to ? <line className={from.state === "visited" && to.state === "visited" ? "is-visited" : ""} key={`${from.id}-${to.id}`} x1={from.x} x2={to.x} y1={from.y} y2={to.y} /> : null)}
        </svg>
          {profile.stars.map((star) => {
            const style = { left: `${star.x}%`, top: `${star.y}%` } as CSSProperties;
            return (
              <button aria-label={`${star.label}, ${statusLabel(star.state)}. ${star.detail}`} aria-pressed={selectedStarId === star.id} className={`passport-star passport-star--${star.state}${selectedStarId === star.id ? " is-selected" : ""}`} key={star.id} onClick={() => setSelectedStarId(star.id)} style={style} type="button">
                <span aria-hidden="true">✦</span>
              </button>
            );
          })}
        </>}
      </div>
      <p className="passport-constellation__help" id="passport-constellation-help">{constellationHelp}</p>
      {selectedStar ? <div className="passport-constellation__selected" role="status"><Star aria-hidden="true" size={15} /><div><strong>{selectedStar.label}</strong><span>{selectedStar.detail}</span></div><small>{statusLabel(selectedStar.state)}</small></div> : null}
      {profile.stars.length > 0 ? <details className="passport-constellation__text">
        <summary>Read the constellation as text</summary>
        <ol>
          {profile.stars.map((star) => <li key={star.id}><strong>{star.label}</strong><span>{star.detail}</span><small>{statusLabel(star.state)}</small></li>)}
        </ol>
      </details> : null}
    </div>
  );
}

function PassportArtifactHistory({ passport }: { passport?: Passport }) {
  if (!passport) {
    return <section aria-labelledby="passport-history-heading" className="passport-history passport-history--empty"><div className="passport-history__empty-heading"><FileText aria-hidden="true" size={16} /><div><strong id="passport-history-heading">Evidence history</strong><span>Versioned after your first confirmed learning gap</span></div></div><p>Your Passport is ready now. No learning evidence has been saved yet; complete a teach-back and confirm what to remember to add the first artifact.</p></section>;
  }
  return (
    <details className="passport-history">
      <summary><FileText aria-hidden="true" size={16} /><span>Evidence history</span><small>artifact + learning context</small></summary>
      <div className="passport-history__body">
        <div className="passport-history__story">
          <span className="passport-card__eyebrow">The move to remember</span>
          <h3>{passport.gap.label}</h3>
          <p>{passport.learnerTakeaway}</p>
          <div className="passport-history__next"><span className="passport-card__eyebrow">Next mission</span><strong>{passport.mission.title}</strong><p>{passport.mission.prompt}</p></div>
        </div>
        <aside className="passport-history__manifest">
          <div className="passport-history__manifest-title"><LockKeyhole aria-hidden="true" size={15} /><span>Private artifact receipt</span></div>
          <dl>
            <div><dt>version</dt><dd>v.{String(passport.manifest.passportVersion).padStart(2, "0")}</dd></div>
            <div><dt>source event</dt><dd>{passport.manifest.sourceEventIds.join(", ")}</dd></div>
            <div><dt>storage</dt><dd>{passport.manifest.storageLabel}</dd></div>
          </dl>
          <p>Technical provenance stays private to this workspace. The share card never exposes raw responses, IDs, checksums, or backend details.</p>
        </aside>
      </div>
    </details>
  );
}

export function LearnerPassport({ passport, profile, compact = false, onOpenMission, onReset }: LearnerPassportProps) {
  const [avatarState, setAvatarState] = useState<AvatarSelectionState>(() => readAvatarState(profile));
  const [notice, setNotice] = useState("");
  const [resetConfirming, setResetConfirming] = useState(false);
  const [resetting, setResetting] = useState(false);
  const selectedAvatarId = avatarState.selectedAvatarId;
  const refreshUsed = useSyncExternalStore(subscribeToAvatarRefresh, getAvatarRefreshSnapshot, getAvatarRefreshServerSnapshot);
  const refreshButtonLabel = refreshUsed ? "Portrait refresh used; reload the page to refresh again" : "Refresh all three portraits";
  const selectedAvatar = profile.avatarOptions.find((option) => option.id === selectedAvatarId) ?? profile.avatarOptions[0];
  const selectedAvatarSrc = selectedAvatar ? avatarSource(selectedAvatar, avatarState.seeds[selectedAvatar.id] ?? sourceSeed(selectedAvatar.sourceUrl, selectedAvatar.id)) : undefined;
  const publicCopy = shareCopy(profile);

  function chooseAvatar(id: PassportAvatarId) {
    const nextState = { ...avatarState, selectedAvatarId: id };
    setAvatarState(nextState);
    persistAvatarState(nextState);
    setNotice("Portrait saved on this device.");
  }

  function refreshPortraits() {
    if (avatarRefreshUsed) return;
    const seeds = createAvatarSeeds(profile);
    pageAvatarSeeds = { catalogKey: avatarCatalogKey(profile), seeds };
    markAvatarRefreshUsed();
    const nextState = { ...avatarState, seeds };
    setAvatarState(nextState);
    persistAvatarState(nextState);
    setNotice("All three portraits refreshed. Reload the page to refresh again.");
  }

  async function shareCard() {
    const shareNavigator = navigator as Navigator & { share?: (data: { title: string; text: string }) => Promise<void> };
    setNotice("Preparing a share-safe card…");
    try {
      if (typeof shareNavigator.share === "function") {
        await shareNavigator.share({ title: `${profile.displayName}'s Orion Passport`, text: publicCopy });
        setNotice("Share card opened.");
        return;
      }
      if (typeof navigator.clipboard?.writeText === "function") {
        await navigator.clipboard.writeText(publicCopy);
        setNotice("Share card copied. It contains only your selected public summary.");
        return;
      }
      setNotice("Share card is ready, but this browser does not provide a share or copy action.");
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setNotice("Sharing was unavailable. Your Passport remains private on this device.");
    }
  }

  function saveCard() {
    if (typeof window.print === "function") {
      window.print();
      setNotice("Print dialog opened. Choose Save as PDF to keep this card.");
    } else {
      setNotice("Save is unavailable in this browser.");
    }
  }

  async function resetLearner() {
    if (!onReset || resetting) return;
    setResetting(true);
    setNotice("Erasing learner data and preparing a fresh registration…");
    try {
      await onReset();
    } catch (error) {
      setResetting(false);
      setResetConfirming(false);
      setNotice(error instanceof Error ? error.message : "Learner data could not be erased. Nothing was reset locally.");
    }
  }

  return (
    <div className={`learner-passport${compact ? " learner-passport--compact" : ""}`}>
      <article className="passport-card" aria-labelledby="passport-card-title">
        <div className="passport-card__topline"><span className="passport-card__eyebrow">Constellation Passport</span><span className="passport-card__privacy">{profile.source === "illustrative-replay" ? "Illustrative replay · not learner data" : passport ? "Private until you share" : "Ready for first star"}</span></div>
        <div className="passport-card__identity">
          <div className="passport-card__portrait-wrap"><div className="passport-card__portrait"><img alt="" onError={(event) => { event.currentTarget.onerror = null; if (selectedAvatar) event.currentTarget.src = selectedAvatar.src; }} src={selectedAvatarSrc} /></div><span className="passport-card__portrait-status"><Sparkles aria-hidden="true" size={12} /> Lorelei portrait</span></div>
          <div className="passport-card__identity-copy"><span className="passport-card__eyebrow">Learner profile</span><h2 id="passport-card-title">{profile.displayName}</h2><p>{profile.handle} · {profile.descriptor}</p><div className="passport-card__summary"><strong>{profile.stats.starsVisited} stars visited</strong><span>{profile.stats.topicsExplored} topics explored</span></div></div>
        </div>
        <div className="passport-card__stats" aria-label="Passport achievements">
          <div><strong>{profile.stats.starsVisited}</strong><span>stars visited</span></div>
          <div><strong>{profile.stats.topicsExplored}</strong><span>topics explored</span></div>
          <div><strong>{profile.stats.teachBacks}</strong><span>teach-backs</span></div>
          <div><strong>{profile.stats.connectionsRepaired}</strong><span>links repaired</span></div>
        </div>
        <div className="passport-card__share-copy"><p>{profile.shareDescription}</p><span>Only the celebration summary is shareable. Learning evidence stays private.</span></div>
        <div className="passport-card__actions">
          <button className="button button--signal" onClick={() => void shareCard()} type="button"><Share2 aria-hidden="true" size={15} /> Share card</button>
          <button className="button button--outline" onClick={saveCard} type="button"><Download aria-hidden="true" size={15} /> Save / print</button>
          {onOpenMission ? <button className="button button--quiet" onClick={onOpenMission} type="button">Continue learning <Link2 aria-hidden="true" size={15} /></button> : null}
        </div>
        <p aria-live="polite" className="passport-card__notice">{notice}</p>
      </article>

      <section aria-labelledby="passport-portrait-heading" className="passport-section passport-portrait-picker">
        <div className="passport-section__heading"><div><span className="passport-card__eyebrow">Make it yours</span><h3 id="passport-portrait-heading">Choose your portrait</h3></div><small>Saved on this device</small></div>
        <div className="passport-avatar-options__toolbar"><p id="passport-avatar-refresh-help">{refreshUsed ? "All three portraits are refreshed. Reload the page to enable this button again." : "Refresh all three portraits once. Reload the page to reset this button."}</p><button aria-describedby="passport-avatar-refresh-help" aria-label={refreshButtonLabel} className="button button--quiet passport-avatar-options__regenerate" disabled={refreshUsed} onClick={refreshPortraits} type="button"><RefreshCw aria-hidden="true" size={14} /> {refreshUsed ? "Refreshed" : "Refresh portraits"}</button></div>
        <div aria-label="Profile portrait templates" className="passport-avatar-options" role="group">
          {profile.avatarOptions.map((option) => <button aria-label={`Use ${option.label} portrait`} aria-pressed={selectedAvatarId === option.id} className={`passport-avatar-option${selectedAvatarId === option.id ? " is-selected" : ""}`} key={option.id} onClick={() => chooseAvatar(option.id)} type="button"><span className="passport-avatar-option__image"><img alt="" onError={(event) => { event.currentTarget.onerror = null; event.currentTarget.src = option.src; }} src={avatarSource(option, avatarState.seeds[option.id] ?? sourceSeed(option.sourceUrl, option.id))} /></span><span>{option.label}</span>{selectedAvatarId === option.id ? <Check aria-hidden="true" size={14} /> : null}</button>)}
        </div>
        <p className="passport-section__note">These are served Lorelei illustrations, not uploaded photos. Each page keeps its portraits stable while you navigate; refresh the page or use the one-time button for a new set. Avatar variation never changes learning progress or share privacy.</p>
      </section>

      <section aria-labelledby="passport-constellation-heading" className="passport-section passport-section--constellation">
        <div className="passport-section__heading"><div><span className="passport-card__eyebrow">Your learning sky</span><h3 id="passport-constellation-heading">{profile.source === "illustrative-replay" ? "Illustrative replay constellation" : profile.stats.starsVisited > 0 ? "The constellation you earned" : "Your constellation starts here"}</h3></div><span className="passport-section__count"><Star aria-hidden="true" size={14} /> {profile.stats.starsVisited} lit</span></div>
        <PassportConstellation profile={profile} />
      </section>

      <section aria-labelledby="passport-milestones-heading" className="passport-section">
        <div className="passport-section__heading"><div><span className="passport-card__eyebrow">Small proof, real progress</span><h3 id="passport-milestones-heading">Milestones</h3></div><span className="passport-section__count"><Award aria-hidden="true" size={14} /> {profile.milestones.filter((item) => item.state === "complete").length} complete</span></div>
        <div className="passport-milestones" role="list">
          {profile.milestones.map((milestone) => <article className={`passport-milestone passport-milestone--${milestone.state}`} key={milestone.id} role="listitem"><div className="passport-milestone__icon">{milestone.state === "complete" ? <Check aria-hidden="true" size={16} /> : milestone.state === "next" ? <Sparkles aria-hidden="true" size={16} /> : <LockKeyhole aria-hidden="true" size={15} />}</div><div><span>{milestone.source}</span><h4>{milestone.title}</h4><p>{milestone.detail}</p></div><strong>{milestone.state === "complete" ? "lit" : milestone.state === "next" ? "next" : "waiting"}</strong></article>)}
        </div>
        <p className="passport-next-unlock"><Sparkles aria-hidden="true" size={15} /><span>{profile.nextUnlock}</span></p>
      </section>

      <section aria-labelledby="passport-topics-heading" className="passport-section passport-topics">
        <div className="passport-section__heading"><div><span className="passport-card__eyebrow">Map legend</span><h3 id="passport-topics-heading">Topics in this passport</h3></div></div>
        {profile.topics.length > 0 ? <div className="passport-topic-list">{profile.topics.map((topic) => <span key={topic}><span aria-hidden="true" />{topic}</span>)}</div> : <p className="passport-topic-list__empty">No topics yet. Your first saved learning event will add one here.</p>}
      </section>

      <PassportArtifactHistory passport={passport} />

      {onReset ? <section aria-labelledby="passport-reset-heading" className="passport-section passport-reset">
        <div className="passport-section__heading"><div><span className="passport-card__eyebrow">Danger zone</span><h3 id="passport-reset-heading">Start over</h3></div><Trash2 aria-hidden="true" size={16} /></div>
        <p>Erase this learner’s Orion data, including memories, attempts, vectors, events, and Passport artifacts. You will return to a blank registration page.</p>
        {resetConfirming ? <div aria-live="polite" className="passport-reset__confirm" role="alert"><strong>This cannot be undone.</strong><span>Confirm only if you want to delete the current learner completely.</span><div className="action-row"><ProcessingButton busy={resetting} busyLabel="Erasing learner data…" className="button--danger" icon={<Trash2 size={15} />} onClick={() => void resetLearner()} statusText={resetting ? "Erasing learner data and preparing a fresh registration…" : undefined}>Yes, delete everything</ProcessingButton><button className="button button--quiet" disabled={resetting} onClick={() => setResetConfirming(false)} type="button">Keep my data</button></div></div> : <button className="button button--outline button--danger" onClick={() => setResetConfirming(true)} type="button">Delete all learner data <Trash2 aria-hidden="true" size={15} /></button>}
      </section> : null}
    </div>
  );
}
