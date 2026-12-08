import { useMemo } from "react";
import type { Json, ScirObject, State } from "@scir/ir/types";
import type { GuardReport } from "@/guard/report";

const ACI: Record<number, string> = {
  1: "#f87171",
  2: "#fbbf24",
  3: "#4ade80",
  4: "#67e8f9",
  5: "#60a5fa",
  6: "#e879f9",
  7: "#c8d3e0",
  8: "#65707e",
  9: "#dbe3ec",
  250: "#8b95a4",
};

function num(value: Json | undefined, fallback = 0): number {
  return typeof value === "number" ? value : fallback;
}

function pt(value: Json | undefined): [number, number] {
  if (Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number") {
    return [value[0], value[1]];
  }
  return [0, 0];
}

export function cadText(value: string): string {
  return value.replace(/%%c/gi, "Ø").replace(/%%d/gi, "°").replace(/%%p/gi, "±");
}

const GEOMETRY = new Set(["line", "circle", "arc", "polyline", "text", "dimension"]);

export interface CanvasProps {
  report: GuardReport;
  view: "initial" | "final";
  fit: "sheet" | "part";
  hiddenLayers: Set<string>;
  selectedTarget?: string;
  onTarget: (id: string | null) => void;
}

/** Framing box over drawn geometry, ignoring text and title-block strings. */
function frameOf(objects: ScirObject[]): { minX: number; minY: number; maxX: number; maxY: number } {
  const points: [number, number][] = [];
  const spurs: number[] = [];
  for (const object of objects) {
    if (object.type === "dimension") {
      points.push(pt(object.properties.p1), pt(object.properties.p2), pt(object.properties.dimLine), pt(object.properties.textAt));
      continue;
    }
    if (object.type === "line") {
      points.push(pt(object.properties.a), pt(object.properties.b));
    } else if (object.type === "circle" || object.type === "arc") {
      const c = pt(object.properties.center);
      const r = num(object.properties.radius);
      spurs.push(c[0] - r, c[0] + r);
      points.push([c[0] - r, c[1] - r], [c[0] + r, c[1] + r]);
    } else if (object.type === "polyline") {
      for (const point of Array.isArray(object.properties.points) ? (object.properties.points as Json[]) : []) points.push(pt(point));
    }
  }
  if (points.length === 0) return { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
}

export function CadCanvas({ report, view, fit, hiddenLayers, selectedTarget, onTarget }: CanvasProps) {
  const extents = useMemo(() => {
    if (fit === "sheet") return report.drawing.extents;
    const shapes = report.state.initial.objects.filter(
      (object) => ["line", "circle", "arc", "polyline", "dimension"].includes(object.type) && !hiddenLayers.has(String(object.properties.layer ?? "")),
    );
    return frameOf(shapes);
  }, [fit, report, hiddenLayers]);
  const pad = Math.max(10, (extents.maxX - extents.minX) * 0.09);
  const minX = extents.minX - pad;
  const maxX = extents.maxX + pad;
  const minY = extents.minY - pad - 8;
  const maxY = extents.maxY + pad;
  const k = maxY + minY;
  const fy = (y: number) => k - y;

  const colorByLayer = useMemo(() => {
    const map: Record<string, string> = {};
    for (const layer of report.drawing.layers) map[layer.name] = ACI[layer.colorIndex] ?? "#c8d3e0";
    return map;
  }, [report.drawing.layers]);

  const state: State = view === "final" ? report.state.final : report.state.initial;
  const other: State = view === "final" ? report.state.initial : report.state.final;
  const present = new Set(state.objects.map((object) => object.id));
  const ghosts = other.objects.filter((object) => GEOMETRY.has(object.type) && !present.has(object.id));

  const changed = new Set(report.highlights.changed);
  const blocked = new Set(report.highlights.blocked);
  const removed = new Set(report.highlights.deleted);

  const visible = (object: ScirObject) => !hiddenLayers.has(String(object.properties.layer ?? ""));

  function strokeFor(object: ScirObject): { stroke: string; width: number; dash?: string; opacity: number } {
    const base = colorByLayer[String(object.properties.layer ?? "")] ?? "#c8d3e0";
    if (object.id === selectedTarget) return { stroke: "#7dd3fc", width: 2.4, opacity: 1 };
    if (blocked.has(object.id)) return { stroke: "#f87171", width: 2.2, opacity: 1 };
    if (removed.has(object.id)) return { stroke: "#f87171", width: 1.4, dash: "4 3", opacity: 0.75 };
    if (changed.has(object.id)) return { stroke: "#fbbf24", width: 1.8, opacity: 1 };
    return { stroke: base, width: 0.9, opacity: 0.95 };
  }

  const dimensions = state.objects.filter((object) => object.type === "dimension" && visible(object));
  const shapes = state.objects.filter((object) => object.type !== "dimension" && object.type !== "text" && GEOMETRY.has(object.type) && visible(object));
  const labels = state.objects.filter((object) => object.type === "text" && visible(object));

  return (
    <svg viewBox={`${minX} ${minY} ${maxX - minX} ${maxY - minY}`} role="img" aria-label="Parsed DXF drawing">
      <defs>
        <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M20 0H0V20" fill="none" stroke="#12171d" strokeWidth="0.5" />
        </pattern>
      </defs>
      <rect x={minX} y={minY} width={maxX - minX} height={maxY - minY} fill="url(#grid)" />

      {ghosts
        .filter((object) => visible(object))
        .map((object) => (
          <Shape
            key={`ghost-${object.id}`}
            object={object}
            fy={fy}
            stroke="#f87171"
            width={1.2}
            dash="3 3"
            opacity={0.35}
            onTarget={onTarget}
          />
        ))}

      {dimensions.map((object) => (
        <Dimension
          key={object.id}
          object={object}
          fy={fy}
          stroke={strokeFor(object).stroke}
          width={strokeFor(object).width}
          opacity={strokeFor(object).opacity}
          selected={object.id === selectedTarget}
          onTarget={onTarget}
        />
      ))}

      {shapes.map((object) => {
        const style = strokeFor(object);
        return (
          <Shape
            key={object.id}
            object={object}
            fy={fy}
            stroke={style.stroke}
            width={style.width}
            dash={style.dash}
            opacity={style.opacity}
            onTarget={onTarget}
          />
        );
      })}

      {labels.map((object) => {
        const [x, y] = pt(object.properties.at);
        const style = strokeFor(object);
        return (
          <text
            key={object.id}
            x={x}
            y={fy(y)}
            fontSize={Math.max(num(object.properties.height), 2.6)}
            fill={style.stroke}
            opacity={style.opacity}
            fontFamily="ui-monospace, Menlo, monospace"
            onClick={() => onTarget(object.id)}
            style={{ cursor: "pointer" }}
          >
            {cadText(String(object.properties.text ?? ""))}
          </text>
        );
      })}

      <text x={minX + 6} y={fy(minY + 10)} fontSize={5} fill="#4b5563" fontFamily="ui-monospace, monospace">
        {report.drawing.units} · {report.drawing.file.split("/").pop()}
      </text>
    </svg>
  );
}

interface ShapeProps {
  object: ScirObject;
  fy: (y: number) => number;
  stroke: string;
  width: number;
  dash?: string;
  opacity: number;
  onTarget: (id: string | null) => void;
}

function Shape({ object, fy, stroke, width, dash, opacity, onTarget }: ShapeProps) {
  const p = object.properties;
  const common = {
    stroke,
    strokeWidth: width,
    ...(dash ? { strokeDasharray: dash } : {}),
    fill: "none",
    opacity,
    onClick: () => onTarget(object.id),
    style: { cursor: "pointer" as const },
  };

  if (object.type === "line") {
    const a = pt(p.a);
    const b = pt(p.b);
    return <line x1={a[0]} y1={fy(a[1])} x2={b[0]} y2={fy(b[1])} {...common} />;
  }
  if (object.type === "circle") {
    const c = pt(p.center);
    return <circle cx={c[0]} cy={fy(c[1])} r={num(p.radius)} {...common} />;
  }
  if (object.type === "arc") {
    const c = pt(p.center);
    const r = num(p.radius);
    const a1 = (num(p.startAngle) * Math.PI) / 180;
    const a2 = (num(p.endAngle) * Math.PI) / 180;
    const sweep = ((num(p.endAngle) - num(p.startAngle) + 360) % 360) > 180 ? 1 : 0;
    const x1 = c[0] + r * Math.cos(a1);
    const y1 = c[1] + r * Math.sin(a1);
    const x2 = c[0] + r * Math.cos(a2);
    const y2 = c[1] + r * Math.sin(a2);
    return (
      <path
        d={`M ${x1} ${fy(y1)} A ${r} ${r} 0 ${sweep} 0 ${x2} ${fy(y2)}`}
        {...common}
      />
    );
  }
  if (object.type === "polyline") {
    const points = Array.isArray(p.points) ? (p.points as Json[]) : [];
    const d = points
      .map((point, index) => `${index === 0 ? "M" : "L"} ${pt(point)[0]} ${fy(pt(point)[1])}`)
      .join(" ");
    return <path d={`${d}${p.closed === true ? " Z" : ""}`} {...common} />;
  }
  return null;
}

interface DimensionProps {
  object: ScirObject;
  fy: (y: number) => number;
  stroke: string;
  width: number;
  opacity: number;
  selected: boolean;
  onTarget: (id: string | null) => void;
}

function Dimension({ object, fy, stroke, width, opacity, selected, onTarget }: DimensionProps) {
  const p = object.properties;
  const p1 = pt(p.p1);
  const p2 = pt(p.p2);
  const line = pt(p.dimLine);
  const textAt = pt(p.textAt);
  const diameter = num(p.dimensionType) === 3;
  const vertical = Math.abs(num(p.angle)) % 180 === 90;

  const measure = num(p.measurement);
  const nominal = num(p.nominal, measure);
  const drifted = Math.abs(measure - nominal) > 1e-9;

  const text = `${diameter ? "Ø" : ""}${measure}`;
  const ext = { stroke, strokeWidth: Math.max(width * 0.45, 0.4), opacity: opacity * 0.55, fill: "none" };
  const common = { stroke, strokeWidth: Math.max(width * 0.65, 0.5), opacity, fill: "none" };

  return (
    <g onClick={() => onTarget(object.id)} style={{ cursor: "pointer" }}>
      {diameter ? (
        <line x1={line[0]} y1={fy(line[1])} x2={textAt[0]} y2={fy(textAt[1])} {...common} />
      ) : (
        <>
          <line x1={p1[0]} y1={fy(p1[1])} x2={vertical ? line[0] : p1[0]} y2={fy(vertical ? p1[1] : line[1])} {...ext} />
          <line x1={p2[0]} y1={fy(p2[1])} x2={vertical ? line[0] : p2[0]} y2={fy(vertical ? p2[1] : line[1])} {...ext} />
          <line
            x1={vertical ? line[0] : p1[0]}
            y1={fy(vertical ? p1[1] : line[1])}
            x2={vertical ? line[0] : p2[0]}
            y2={fy(vertical ? p2[1] : line[1])}
            {...common}
          />
        </>
      )}
      <text
        x={textAt[0]}
        y={fy(textAt[1])}
        fontSize={5}
        textAnchor="middle"
        fill={drifted ? "#fbbf24" : stroke}
        fontFamily="ui-monospace, Menlo, monospace"
        opacity={1}
        stroke="none"
      >
        {text}
      </text>
      {selected ? (
        <text
          x={textAt[0]}
          y={fy(textAt[1]) + 6.5}
          fontSize={3.6}
          textAnchor="middle"
          fill="#7dd3fc"
          fontFamily="ui-monospace, Menlo, monospace"
          stroke="none"
        >
          nominal {nominal}
        </text>
      ) : null}
    </g>
  );
}
