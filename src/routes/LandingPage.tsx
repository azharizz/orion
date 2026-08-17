import {
  useState,
  useSyncExternalStore,
  type AnimationEvent,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { Link } from "react-router-dom";
import { BookArt } from "../components/visual/BookArt";

const SCENES = ["top", "memory", "passport"] as const;
type SceneId = (typeof SCENES)[number];
type LandingSnapshot = {
  scene: number;
  menuOpen: boolean;
  paused: boolean;
};

const initialSnapshot: LandingSnapshot = { scene: 0, menuOpen: false, paused: false };
let landingSnapshot = initialSnapshot;
let landingTimer: number | undefined;
let firstSchedule = true;
let runtimeCleanup: (() => void) | undefined;
const landingListeners = new Set<() => void>();

function notifyLanding() {
  landingListeners.forEach((listener) => listener());
}

function updateLanding(patch: Partial<LandingSnapshot>) {
  landingSnapshot = { ...landingSnapshot, ...patch };
  notifyLanding();
}

function scheduleLanding() {
  window.clearTimeout(landingTimer);
  if (landingSnapshot.paused || landingSnapshot.menuOpen) return;

  const wait = firstSchedule ? 8200 : 5000;
  firstSchedule = false;
  landingTimer = window.setTimeout(() => {
    updateLanding({ scene: (landingSnapshot.scene + 1) % SCENES.length });
    scheduleLanding();
  }, wait);
}

function setLandingScene(next: number) {
  updateLanding({ scene: (next + SCENES.length) % SCENES.length });
}

function setLandingMenu(open: boolean) {
  updateLanding({ menuOpen: open });
  scheduleLanding();
}

function setLandingPaused(paused: boolean) {
  updateLanding({ paused });
  scheduleLanding();
}

function startLandingRuntime() {
  if (runtimeCleanup) return;

  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  if (reducedMotion && !landingSnapshot.paused) landingSnapshot = { ...landingSnapshot, paused: true };

  let wheelLock = false;
  let touchStartY: number | null = null;

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") setLandingMenu(false);
    if (event.key.toLowerCase() === "p") setLandingPaused(!landingSnapshot.paused);
    if (event.key === "ArrowDown" || event.key === "PageDown" || event.key === " ") {
      event.preventDefault();
      setLandingMenu(false);
      setLandingScene(landingSnapshot.scene + 1);
      scheduleLanding();
    }
    if (event.key === "ArrowUp" || event.key === "PageUp") {
      event.preventDefault();
      setLandingMenu(false);
      setLandingScene(landingSnapshot.scene - 1);
      scheduleLanding();
    }
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    if (landingSnapshot.menuOpen || wheelLock || Math.abs(event.deltaY) < 12) return;
    wheelLock = true;
    setLandingScene(landingSnapshot.scene + (event.deltaY > 0 ? 1 : -1));
    scheduleLanding();
    window.setTimeout(() => {
      wheelLock = false;
    }, 700);
  };

  const onTouchStart = (event: TouchEvent) => {
    touchStartY = event.changedTouches[0]?.clientY ?? null;
  };

  const onTouchEnd = (event: TouchEvent) => {
    if (touchStartY === null || landingSnapshot.menuOpen) return;
    const delta = touchStartY - (event.changedTouches[0]?.clientY ?? touchStartY);
    if (Math.abs(delta) > 42) {
      setLandingScene(landingSnapshot.scene + (delta > 0 ? 1 : -1));
      scheduleLanding();
    }
    touchStartY = null;
  };

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("touchstart", onTouchStart, { passive: true });
  window.addEventListener("touchend", onTouchEnd, { passive: true });
  scheduleLanding();

  runtimeCleanup = () => {
    window.clearTimeout(landingTimer);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("wheel", onWheel);
    window.removeEventListener("touchstart", onTouchStart);
    window.removeEventListener("touchend", onTouchEnd);
    runtimeCleanup = undefined;
    firstSchedule = true;
    landingSnapshot = initialSnapshot;
  };
}

function subscribeLanding(listener: () => void) {
  landingListeners.add(listener);
  if (landingListeners.size === 1) startLandingRuntime();

  return () => {
    landingListeners.delete(listener);
    if (landingListeners.size === 0) runtimeCleanup?.();
  };
}

function getLandingSnapshot() {
  return landingSnapshot;
}

function getLandingServerSnapshot() {
  return initialSnapshot;
}

let activeStarfieldCleanup: (() => void) | undefined;

function attachStarfield(canvas: HTMLCanvasElement | null): void {
  if (!canvas) {
    activeStarfieldCleanup?.();
    activeStarfieldCleanup = undefined;
    return;
  }
  activeStarfieldCleanup?.();
  const context = canvas.getContext("2d");
  if (!context) return;

  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const meteors: Array<{
    angle: number;
    brightness: number;
    length: number;
    speed: number;
    x: number;
    y: number;
    tailX?: number;
    tailY?: number;
  }> = [];
  let width = 0;
  let height = 0;
  let ratio = 1;
  let seed = 85;
  let previousTime = 0;
  let frame = 0;

  const random = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };

  const createMeteor = (initial = false) => ({
    angle: Math.PI / 2 + 0.1 + random() * 0.3,
    brightness: 0.25 + random() * 0.72,
    length: 16 + random() * 70,
    speed: 100 + random() * 260,
    x: random() * (width || window.innerWidth),
    y: initial ? random() * (height || window.innerHeight) : -20 - random() * 180,
  });

  for (let index = 0; index < 30; index += 1) meteors.push(createMeteor(true));

  const resize = () => {
    const bounds = canvas.getBoundingClientRect();
    width = bounds.width;
    height = bounds.height;
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(width * ratio));
    canvas.height = Math.max(1, Math.floor(height * ratio));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
  };

  const resetMeteor = (meteor: (typeof meteors)[number]) => {
    meteor.angle = Math.PI / 2 + 0.1 + random() * 0.3;
    meteor.brightness = 0.25 + random() * 0.72;
    meteor.length = 16 + random() * 70;
    meteor.speed = 100 + random() * 260;
    meteor.x = random() * width;
    meteor.y = -20 - random() * 180;
  };

  const paint = (time: number) => {
    const delta = previousTime ? Math.min((time - previousTime) / 1000, 0.05) : 0;
    previousTime = time;
    context.clearRect(0, 0, width, height);
    context.globalCompositeOperation = "source-over";
    context.lineCap = "round";
    meteors.forEach((meteor) => {
      meteor.x += Math.cos(meteor.angle) * meteor.speed * delta;
      meteor.y += Math.sin(meteor.angle) * meteor.speed * delta;
      if (meteor.y > height + meteor.length || meteor.x < -meteor.length || meteor.x > width + meteor.length) resetMeteor(meteor);
      meteor.tailX = meteor.x - Math.cos(meteor.angle) * meteor.length;
      meteor.tailY = meteor.y - Math.sin(meteor.angle) * meteor.length;
    });

    context.beginPath();
    for (const meteor of meteors) {
      if (meteor.brightness >= 0.72) continue;
      context.moveTo(meteor.tailX ?? meteor.x, meteor.tailY ?? meteor.y);
      context.lineTo(meteor.x, meteor.y);
    }
    context.strokeStyle = "rgba(141,184,232,.34)";
    context.lineWidth = 1;
    context.stroke();

    context.beginPath();
    for (const meteor of meteors) {
      if (meteor.brightness < 0.72) continue;
      context.moveTo(meteor.tailX ?? meteor.x, meteor.tailY ?? meteor.y);
      context.lineTo(meteor.x, meteor.y);
    }
    context.strokeStyle = "rgba(243,247,255,.78)";
    context.lineWidth = 1.35;
    context.stroke();
  };

  const animate = (time: number) => {
    paint(time);
    if (!reduceMotion) frame = window.requestAnimationFrame(animate);
  };

  resize();
  window.addEventListener("resize", resize, { passive: true });
  animate(0);

  activeStarfieldCleanup = () => {
    window.cancelAnimationFrame(frame);
    window.removeEventListener("resize", resize);
  };
}

let activeMemoryRunnerCleanup: (() => void) | undefined;

function attachMemoryRunner(game: HTMLElement | null): void {
  if (!game) {
    activeMemoryRunnerCleanup?.();
    activeMemoryRunnerCleanup = undefined;
    return;
  }
  activeMemoryRunnerCleanup?.();
  const runner = game.querySelector<HTMLElement>("#dinoRunner");
  const obstacle = game.querySelector<HTMLElement>("#dinoObstacle");
  const status = game.querySelector<HTMLElement>("#dinoStatus");
  const score = game.querySelector<HTMLElement>("#dinoScore");
  if (!runner || !obstacle || !status || !score) return;

  let runnerY = 0;
  let velocity = 0;
  let obstacleX = 1.1;
  let previousTime = 0;
  let scoreValue = 1;
  let nextAutoJump = 2600;
  let hit = false;
  let frame = 0;
  let resetTimer: number | undefined;

  const jump = () => {
    if (runnerY > 0.05 || hit) return;
    velocity = -11.5;
    runner.classList.add("is-jumping");
    status.textContent = "JUMP / RETRIEVE";
  };

  const resetObstacle = () => {
    obstacleX = 1.1 + Math.random() * 0.28;
    scoreValue += 1;
    score.textContent = String(scoreValue).padStart(4, "0");
  };

  const registerHit = () => {
    hit = true;
    game.classList.add("is-hit");
    status.textContent = "GAP DETECTED / REFRAME";
    resetTimer = window.setTimeout(() => {
      hit = false;
      game.classList.remove("is-hit");
      status.textContent = "RUNNING / TAP TO JUMP";
      resetObstacle();
    }, 850);
  };

  const onPointerDown = () => {
    game.focus();
    jump();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== " " && event.key !== "ArrowUp") return;
    event.preventDefault();
    event.stopPropagation();
    jump();
  };

  const animate = (time: number) => {
    const delta = previousTime ? Math.min((time - previousTime) / 1000, 0.05) : 0;
    previousTime = time;

    velocity += 30 * delta;
    runnerY += velocity * delta;
    if (runnerY >= 0) {
      runnerY = 0;
      velocity = 0;
      runner.classList.remove("is-jumping");
      if (!hit) status.textContent = "RUNNING / TAP TO JUMP";
    }

    obstacleX -= 0.34 * delta;
    if (obstacleX < -0.1 && !hit) resetObstacle();
    obstacle.style.left = `${obstacleX * 100}%`;
    runner.style.setProperty("--runner-y", `${runnerY}rem`);

    if (!hit && obstacleX < 0.24 && obstacleX > 0.12 && runnerY > -1.65) registerHit();
    if (!hit && time > nextAutoJump && runnerY === 0) {
      jump();
      nextAutoJump = time + 3600 + Math.random() * 1800;
    }

    frame = window.requestAnimationFrame(animate);
  };

  game.addEventListener("pointerdown", onPointerDown);
  game.addEventListener("keydown", onKeyDown);
  frame = window.requestAnimationFrame(animate);

  activeMemoryRunnerCleanup = () => {
    window.cancelAnimationFrame(frame);
    window.clearTimeout(resetTimer);
    game.removeEventListener("pointerdown", onPointerDown);
    game.removeEventListener("keydown", onKeyDown);
  };
}

function IntroLoader() {
  const [phase, setPhase] = useState<"open" | "closing" | "closed">("open");

  const handleTimerEnd = (event: AnimationEvent<HTMLSpanElement>) => {
    if (event.animationName === "landing-loader-open-delay") setPhase("closing");
    if (event.animationName === "landing-loader-close-delay") setPhase("closed");
  };

  if (phase === "closed") return null;

  return (
    <div className={`intro-loader ${phase === "closing" ? "is-closing" : ""}`} role="status" aria-live="polite" aria-label="Loading Orion">
      <div className="intro-loader__grid" aria-hidden="true" />
      <div className="intro-loader__constellation" aria-hidden="true">
        <span className="intro-loader__thread intro-loader__thread--one" />
        <span className="intro-loader__thread intro-loader__thread--two" />
        <span className="intro-loader__thread intro-loader__thread--three" />
        <span className="intro-loader__thread intro-loader__thread--four" />
        <span className="intro-loader__node intro-loader__node--one" />
        <span className="intro-loader__node intro-loader__node--two" />
        <span className="intro-loader__node intro-loader__node--three" />
        <span className="intro-loader__node intro-loader__node--four" />
      </div>
      <div className="intro-loader__emblem" aria-hidden="true">
        <span className="intro-loader__orbit" />
        <span className="intro-loader__orbit intro-loader__orbit--inner" />
      </div>
      <BookArt loader />
      <div className="intro-loader__trajectory" aria-hidden="true"><span className="intro-loader__star" /></div>
      <div className="intro-loader__copy">
        <span className="intro-loader__index">MEMORY FIELD 01 / ORION</span>
        <strong><span>ORION</span></strong>
        <span className="intro-loader__caption">RETRIEVE / REFRAME / RETURN</span>
      </div>
      <p className="intro-loader__pickup"><span>Make learning</span><br /><span>stay with you.</span></p>
      <div className="intro-loader__rail intro-loader__rail--left" aria-hidden="true"><span>MN / 00.001</span><i /><span>READ</span></div>
      <div className="intro-loader__rail intro-loader__rail--right" aria-hidden="true"><span>MEMORY SYSTEM</span><i /><span>WRITE</span></div>
      <div className="intro-loader__footer"><span>OPENING MEMORY FIELD</span><span>01 / 03</span></div>
      <span
        aria-hidden="true"
        className={`orion-reference-landing__timer orion-reference-landing__timer--${phase}`}
        key={phase}
        onAnimationEnd={handleTimerEnd}
      />
    </div>
  );
}

function sceneIndex(id: SceneId) {
  return SCENES.indexOf(id);
}

function handleSceneLink(event: MouseEvent<HTMLAnchorElement>, id: SceneId) {
  event.preventDefault();
  setLandingMenu(false);
  setLandingScene(sceneIndex(id));
  scheduleLanding();
}

export function LandingPage() {
  const landing = useSyncExternalStore(subscribeLanding, getLandingSnapshot, getLandingServerSnapshot);
  const sceneId = SCENES[landing.scene];

  return (
    <div className="orion-reference-landing" data-scene={sceneId}>
      <IntroLoader />

      <header className="site-header" aria-label="Primary navigation">
        <a className="brand" href="#top" aria-label="Orion home" onClick={(event) => handleSceneLink(event, "top")}>
          <BookArt className="landing-brand-art" decorative />
          <span className="brand-word">Orion</span>
        </a>
        <div className="header-controls">
          <button className="auto-toggle" id="autoToggle" type="button" aria-pressed={landing.paused} data-paused={landing.paused} onClick={() => setLandingPaused(!landing.paused)}>
            {landing.paused ? "Play" : "Pause"}
          </button>
          <button className="menu-trigger" type="button" aria-label={landing.menuOpen ? "Close index" : "Open index"} aria-expanded={landing.menuOpen} aria-controls="menuPanel" onClick={() => setLandingMenu(!landing.menuOpen)}>
            <span className="menu-trigger__label">Index</span>
            <span className="menu-trigger__lines" aria-hidden="true" />
          </button>
        </div>
      </header>

      <nav className={`menu-panel ${landing.menuOpen ? "is-open" : ""}`} id="menuPanel" aria-label="Page index" aria-hidden={!landing.menuOpen}>
        <div className="menu-panel__statement">Remember the gap.<br /><em>Repair the next one.</em></div>
        <div className="menu-panel__links">
          <a href="#top" onClick={(event) => handleSceneLink(event, "top")}><span className="menu-panel__number">01</span><span className="menu-panel__title">Open the loop</span></a>
          <a href="#memory" onClick={(event) => handleSceneLink(event, "memory")}><span className="menu-panel__number">02</span><span className="menu-panel__title">See the gap</span></a>
          <a href="#passport" onClick={(event) => handleSceneLink(event, "passport")}><span className="menu-panel__number">03</span><span className="menu-panel__title">Change the next mission</span></a>
          <a href="/docs/index.html"><span className="menu-panel__number">04</span><span className="menu-panel__title">Read the documentation</span></a>
        </div>
      </nav>

      <div className="edge-label edge-label--left">© 2026 · Orion</div>
      <div className="edge-label edge-label--right">Remember the gap</div>

      <div className="page-count" aria-label="Current page">
        <span className="page-count__current" id="pageCurrent">{String(landing.scene + 1).padStart(2, "0")}</span><span className="page-count__slash">/</span><span>03</span>
      </div>

      <nav className="dot-nav" aria-label="Slide navigation">
        {SCENES.map((id, index) => (
          <button
            className={index === landing.scene ? "is-active" : ""}
            key={id}
            type="button"
            data-target={id}
            aria-label={`Go to slide ${index + 1}`}
            aria-current={index === landing.scene ? "step" : undefined}
            onClick={() => {
              setLandingScene(index);
              scheduleLanding();
            }}
          />
        ))}
      </nav>

      <main className="deck" id="deck" aria-live="polite" aria-label={`Orion chapter ${landing.scene + 1}: ${sceneId}`}>
        <section className={`slide hero ${landing.scene === 0 ? "is-active" : ""} ${landing.scene > 0 ? "is-before" : ""}`} id="top" data-tone="dark" data-page="01">
          <canvas className="hero__canvas" id="starsCanvas" ref={attachStarfield} aria-label="Falling star field" />
          <div className="hero__wash" aria-hidden="true" />
          <div className="slide__inner">
            <div className="hero__layout">
              <div className="hero__copy">
                <div className="hero__eyebrow"><span>MEMORY FIELD / 01</span><span>ORION SIGNAL</span></div>
                <h1><span>Learn once.</span><span><em>Remember differently.</em></span></h1>
                <p className="hero__lede">Every explanation leaves a signal. Orion follows it forward and changes the next thing you are asked to teach.</p>
                <div className="hero__readout"><span>signal / explanation gap</span><strong>active · retrievable</strong></div>
                <Link className="hero__cta" to="/app">Enter the memory field <span className="arrow">→</span></Link>
              </div>
              <div className="hero__visual" aria-hidden="true"><BookArt /></div>
            </div>
            <div className="hero__social" aria-label="Orion chapters">
              <a href="#memory" aria-label="Open the memory chapter" onClick={(event) => handleSceneLink(event, "memory")}>◧</a>
              <a href="#passport" aria-label="Open the passport chapter" onClick={(event) => handleSceneLink(event, "passport")}>◎</a>
            </div>
          </div>
        </section>

        <section className={`slide memory ${landing.scene === 1 ? "is-active" : ""} ${landing.scene > 1 ? "is-before" : ""}`} id="memory" data-tone="light" data-page="02">
          <div className="slide__inner">
            <div className="memory__layout">
              <div className="memory__copy">
                <p className="kicker">02 / The memory gap</p>
                <h2>The gap<br />is <em>moving.</em></h2>
                <p>Orion turns a missed reasoning step into a retrieval run. Jump the gap, name the missing link, and return with a stronger explanation.</p>
              </div>
              <article className="dino-game" id="memoryRunner" ref={attachMemoryRunner} tabIndex={0} aria-label="Orion memory runner. Press space or tap to jump over the learning gap.">
                <div className="dino-game__header"><span id="dinoStatus">RUNNING / TAP TO JUMP</span></div>
                <div className="dino-game__viewport">
                  <div className="dino-game__moon" aria-hidden="true" />
                  <div className="dino-game__constellation" aria-hidden="true"><i /><i /><i /><i /></div>
                  <div className="dino-obstacle" id="dinoObstacle" aria-hidden="true"><span /></div>
                  <div className="dino-runner" id="dinoRunner" aria-hidden="true">
                    <svg className="runner-art" viewBox="0 0 190 140">
                      <g className="runner-legs"><path d="M70 96v27H55M103 96v27h16" /><path className="runner-leg runner-leg--back" d="M74 96v27H60M108 96v27h16" /></g>
                      <path className="runner-tail" d="M52 75C33 75 24 65 18 50h17c5 9 12 13 24 13" />
                      <path className="runner-body" d="M47 91V54c0-9 7-16 16-16h50c17 0 29 11 29 28v14h15v27h-28v-8H47Z" />
                      <path className="runner-neck" d="M105 54V28h39v15h15v28h-30" />
                      <rect className="runner-eye" x="132" y="42" width="5" height="5" rx="1" />
                      <path className="runner-signal" d="M74 54h28M74 65h18M74 76h32" />
                      <path className="runner-spike" d="M73 38l8-15 9 15 11-18 9 18" />
                    </svg>
                  </div>
                  <div className="dino-game__ground" aria-hidden="true" />
                  <div className="dino-game__hint">SPACE / TAP TO JUMP</div>
                </div>
                <div className="dino-game__footer"><span>gap: missing third variable</span><span>run <strong id="dinoScore">0001</strong></span></div>
              </article>
            </div>
            <div className="memory__foot"><span>01 / Explain</span><span>02 / Confirm</span><span>03 / Persist</span><span>04 / Return with a different question</span></div>
          </div>
        </section>

        <section className={`slide passport ${landing.scene === 2 ? "is-active" : ""}`} id="passport" data-tone="sage" data-page="03">
          <div className="slide__inner">
            <div className="passport__layout">
              <div className="passport__copy">
                <p className="kicker">03 / The return signal</p>
                <h2>Memory<br /><em>changes motion.</em></h2>
                <p>When the learner returns, Orion routes the next teach-back through the gap it remembers, then writes a new passport artifact.</p>
                <a className="text-link" href="#top" onClick={(event) => handleSceneLink(event, "top")}>Restart the orbit <span className="arrow">↗</span></a>
              </div>
              <article className="memory-constellation" aria-label="Animated Teach-Back Passport memory constellation">
                <div className="memory-constellation__top"><span>TEACH-BACK PASSPORT / V.02</span><span>LIVE MEMORY</span></div>
                <div className="memory-constellation__stage">
                  <div className="memory-constellation__orbit memory-constellation__orbit--one" />
                  <div className="memory-constellation__orbit memory-constellation__orbit--two" />
                  <div className="memory-constellation__node memory-constellation__node--gap"><span>GAP</span><strong>third<br />variable</strong></div>
                  <div className="memory-constellation__node memory-constellation__node--repair"><span>REPAIR</span><strong>counter<br />example</strong></div>
                  <div className="memory-constellation__node memory-constellation__node--return"><span>RETURN</span><strong>new<br />mission</strong></div>
                  <div className="memory-constellation__core"><span>MN</span><strong>memory<br />present</strong></div>
                </div>
                <div className="memory-constellation__footer"><span>retrieved / attempt-001</span><span>artifact / S3 + CockroachDB</span></div>
              </article>
            </div>
            <div className="passport__foot"><span>Orion / one page · three chapters</span><span>CockroachDB · DVI · MCP · S3</span></div>
          </div>
        </section>
      </main>

      <div className="progress" id="progress" aria-hidden="true" style={{ "--progress": `${((landing.scene + 1) / SCENES.length) * 100}%` } as CSSProperties} />
    </div>
  );
}

export default LandingPage;
