import type { SVGAttributes } from "react";

export interface SignalMarkProps extends Omit<SVGAttributes<SVGSVGElement>, "role"> {
  /** Provide a label only when the mark carries meaning beyond decoration. */
  label?: string;
  size?: number | string;
  tone?: "dark" | "light";
}

export function SignalMark({
  className,
  label,
  size = 44,
  tone = "dark",
  ...props
}: SignalMarkProps) {
  const classes = [
    "orion-signal-mark",
    tone === "light" ? "orion-signal-mark--light" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <svg
      {...props}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={classes}
      focusable="false"
      height={size}
      role={label ? "img" : undefined}
      viewBox="0 0 48 48"
      width={size}
    >
      {label ? <title>{label}</title> : null}
      <path
        className="orion-signal-mark__outer"
        d="M24 2.5 46 44.5H2L24 2.5Z"
      />
      <path
        className="orion-signal-mark__cutout"
        d="m24 9.7 13.9 27.1H10.1L24 9.7Z"
      />
      <path
        className="orion-signal-mark__seam"
        d="M24 16.5v17.2m0-8.6 7.3-3.6m-7.3 3.6-7.3-3.6"
      />
    </svg>
  );
}

export default SignalMark;
