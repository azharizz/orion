import type { SVGAttributes } from "react";

export interface BookArtProps extends Omit<SVGAttributes<SVGSVGElement>, "role"> {
  /** Hide the art when nearby text already names the brand. */
  decorative?: boolean;
  /** Use the accessible label for the large landing-page illustration. */
  label?: string;
  /** Add the intro-loader positioning class without duplicating the artwork. */
  loader?: boolean;
}

export function BookArt({ className, decorative = false, label = "A glimmering open book", loader = false, ...props }: BookArtProps) {
  const classes = ["book-art", loader ? "intro-loader__book-art" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  const accessibleLabel = decorative || loader ? undefined : label;

  return (
    <svg
      {...props}
      aria-hidden={accessibleLabel ? undefined : true}
      aria-label={accessibleLabel}
      className={classes}
      focusable="false"
      height="320"
      role={accessibleLabel ? "img" : undefined}
      viewBox="0 0 440 320"
      width="440"
    >
      {accessibleLabel ? <title>{accessibleLabel}</title> : null}
      <g className="book-art__halo">
        <ellipse cx="220" cy="236" rx="142" ry="22" />
      </g>
      <g className="book-art__pages">
        <path className="book-art__page book-art__page--left" d="M220 98C181 75 127 74 71 103l12 128c51-24 93-25 137-3V98Z" />
        <path className="book-art__page book-art__page--right" d="M220 98c39-23 93-24 149 5l-12 128c-51-24-93-25-137-3V98Z" />
        <path className="book-art__cover book-art__cover--left" d="M220 98C181 75 127 74 71 103l12 128c51-24 93-25 137-3" />
        <path className="book-art__cover book-art__cover--right" d="M220 98c39-23 93-24 149 5l-12 128c-51-24-93-25-137-3" />
        <path className="book-art__crease" d="M220 98v130" />
        <path className="book-art__line book-art__line--left" d="M102 119c34-13 70-11 103 4M104 141c33-12 67-11 101 3M106 163c31-11 65-10 99 3M108 185c30-10 63-9 97 4" />
        <path className="book-art__line book-art__line--right" d="M338 119c-34-13-70-11-103 4M336 141c-33-12-67-11-101 3M334 163c-31-11-65-10-99 3M332 185c-30-10-63-9-97 4" />
      </g>
      <g className="book-art__sparkles">
        <path className="book-art__sparkle book-art__sparkle--one" d="M119 64v24M107 76h24" />
        <path className="book-art__sparkle book-art__sparkle--two" d="M300 43v30M285 58h30" />
        <path className="book-art__sparkle book-art__sparkle--three" d="M356 101v18M347 110h18" />
        <circle className="book-art__sparkle-dot" cx="250" cy="54" r="4" />
      </g>
    </svg>
  );
}

export default BookArt;
