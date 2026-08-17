import type { SVGAttributes } from "react";

export interface OrbitArtProps extends Omit<SVGAttributes<SVGSVGElement>, "role"> {
  /** Provide a label only when this illustration conveys information. */
  label?: string;
  showLabel?: boolean;
}

export function OrbitArt({
  className,
  label,
  showLabel = true,
  ...props
}: OrbitArtProps) {
  const classes = ["orion-orbit-art", className ?? ""].filter(Boolean).join(" ");

  return (
    <svg
      {...props}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={classes}
      focusable="false"
      role={label ? "img" : undefined}
      viewBox="0 0 440 320"
    >
      {label ? <title>{label}</title> : null}

      <ellipse
        className="orion-orbit-art__halo"
        cx="220"
        cy="164"
        rx="168"
        ry="95"
        transform="rotate(-18 220 164)"
      />
      <ellipse
        className="orion-orbit-art__orbit"
        cx="220"
        cy="160"
        rx="184"
        ry="93"
        transform="rotate(-18 220 160)"
      />
      <ellipse
        className="orion-orbit-art__orbit orion-orbit-art__orbit--inner"
        cx="220"
        cy="160"
        rx="126"
        ry="64"
        transform="rotate(34 220 160)"
      />
      <circle className="orion-orbit-art__node" cx="388" cy="106" r="4" />
      <circle className="orion-orbit-art__node" cx="72" cy="218" r="3" />

      <g className="orion-orbit-art__book">
        <path
          className="orion-orbit-art__page orion-orbit-art__page--left"
          d="M220 98C181 75 127 74 71 103l12 128c51-24 93-25 137-3V98Z"
        />
        <path
          className="orion-orbit-art__page orion-orbit-art__page--right"
          d="M220 98c39-23 93-24 149 5l-12 128c-51-24-93-25-137-3V98Z"
        />
        <path
          className="orion-orbit-art__cover"
          d="M220 98C181 75 127 74 71 103l12 128c51-24 93-25 137-3M220 98c39-23 93-24 149 5l-12 128c-51-24-93-25-137-3"
        />
        <path className="orion-orbit-art__crease" d="M220 98v130" />
        <path
          className="orion-orbit-art__line"
          d="M102 119c34-13 70-11 103 4M104 141c33-12 67-11 101 3M106 163c31-11 65-10 99 3M108 185c30-10 63-9 97 4"
        />
        <path
          className="orion-orbit-art__line"
          d="M338 119c-34-13-70-11-103 4M336 141c-33-12-67-11-101 3M334 163c-31-11-65-10-99 3M332 185c-30-10-63-9-97 4"
        />
      </g>

      <g className="orion-orbit-art__sparkles">
        <path className="orion-orbit-art__sparkle" d="M119 64v24M107 76h24" />
        <path className="orion-orbit-art__sparkle" d="M300 43v30M285 58h30" />
        <path className="orion-orbit-art__sparkle" d="M356 101v18M347 110h18" />
        <circle className="orion-orbit-art__sparkle-dot" cx="250" cy="54" r="4" />
      </g>

      {showLabel ? (
        <text className="orion-orbit-art__label" x="286" y="282">
          signal / open field
        </text>
      ) : null}
    </svg>
  );
}

export default OrbitArt;
