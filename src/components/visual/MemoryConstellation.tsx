import type { HTMLAttributes } from "react";

export interface MemoryConstellationNode {
  label: string;
  value: string;
}

export interface MemoryConstellationProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  artifact?: string;
  attempt?: string;
  label?: string;
  nodes?: Partial<Record<"gap" | "repair" | "return", MemoryConstellationNode>>;
  status?: string;
  version?: string;
}

const defaultNodes: Record<"gap" | "repair" | "return", MemoryConstellationNode> = {
  gap: { label: "gap", value: "third variable" },
  repair: { label: "repair", value: "counter example" },
  return: { label: "return", value: "new mission" },
};

const nodeClasses = {
  gap: "orion-memory-constellation__node--gap",
  repair: "orion-memory-constellation__node--repair",
  return: "orion-memory-constellation__node--return",
} as const;

export function MemoryConstellation({
  artifact = "artifact / memory store",
  attempt = "retrieved / attempt-001",
  className,
  label,
  nodes,
  status = "live memory",
  version = "teach-back passport / v.02",
  ...props
}: MemoryConstellationProps) {
  const coreState = status === "memory present" || status === "live memory"
    ? "present"
    : status === "hypothesis only"
      ? "pending"
      : "inactive";
  const classes = ["orion-memory-constellation", className ?? ""]
    .filter(Boolean)
    .join(" ");
  const resolvedNodes = {
    gap: { ...defaultNodes.gap, ...nodes?.gap },
    repair: { ...defaultNodes.repair, ...nodes?.repair },
    return: { ...defaultNodes.return, ...nodes?.return },
  };

  return (
    <div
      {...props}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={classes}
      role={label ? "img" : undefined}
    >
      <div className="orion-memory-constellation__header">
        <span>{version}</span>
        <span>{status}</span>
      </div>

      <div className="orion-memory-constellation__stage">
        <div className="orion-memory-constellation__orbit orion-memory-constellation__orbit--one" />
        <div className="orion-memory-constellation__orbit orion-memory-constellation__orbit--two" />
        {(Object.keys(nodeClasses) as Array<keyof typeof nodeClasses>).map((key) => {
          const node = resolvedNodes[key];

          return (
            <div className={`orion-memory-constellation__node ${nodeClasses[key]}`} key={key}>
              <span>{node.label}</span>
              <strong>
                {node.value.split(" ").map((word, index) => (
                  <span key={`${word}-${index}`}>
                    {index > 0 ? " " : ""}
                    {word}
                  </span>
                ))}
              </strong>
            </div>
          );
        })}
        <div className="orion-memory-constellation__core">
          <span>MN</span>
          <strong>
            memory
            <br />
            {coreState}
          </strong>
        </div>
      </div>

      <div className="orion-memory-constellation__footer">
        <span>{attempt}</span>
        <span>{artifact}</span>
      </div>
    </div>
  );
}

export default MemoryConstellation;
