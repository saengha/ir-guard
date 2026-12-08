import { useMemo, useState } from "react";
import type { Effect, Json, ScirObject } from "@scir/ir/types";
import type { GuardReport, IRNode, StepReport } from "@/guard/report";

type Tab = "ast" | "trace" | "diff" | "layers" | "tools";

const TABS: { id: Tab; label: string }[] = [
  { id: "ast", label: "IR AST" },
  { id: "trace", label: "Trace" },
  { id: "diff", label: "State diff" },
  { id: "layers", label: "Layers" },
  { id: "tools", label: "Tool grant" },
];

export function Inspector({
  report,
  selected,
  hiddenLayers,
  onToggleLayer,
}: {
  report: GuardReport;
  selected: string | null;
  hiddenLayers: Set<string>;
  onToggleLayer: (name: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("ast");
  const step = report.steps.find((item) => item.id === selected) ?? report.steps[0];

  return (
    <section className="panel">
      <div className="panel-head">
        <div className="tabs">
          {TABS.map((item) => (
            <button key={item.id} data-active={tab === item.id} onClick={() => setTab(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <span className="hint">{step ? step.id : "—"}</span>
      </div>
      <div className="panel-body">
        {tab === "ast" ? <AstTab report={report} step={step} /> : null}
        {tab === "trace" ? <TraceTab report={report} selected={selected} /> : null}
        {tab === "diff" ? <DiffTab report={report} /> : null}
        {tab === "layers" ? <LayersTab report={report} hiddenLayers={hiddenLayers} onToggleLayer={onToggleLayer} /> : null}
        {tab === "tools" ? <ToolsTab report={report} /> : null}
      </div>
    </section>
  );
}

function AstTab({ report, step }: { report: GuardReport; step?: StepReport }) {
  const action = report.irActions.find((item) => item.stepId === step?.id)?.action;
  const json = action ? JSON.stringify(action, null, 2) : "";

  return (
    <>
      {step ? (
        <div className="ast">
          <Tree node={step.ir} />
        </div>
      ) : (
        <div className="empty">no steps</div>
      )}
      {action ? (
        <>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12 }}>
            <span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--muted-2)", letterSpacing: "0.12em" }}>
              COMPILED ACTION
            </span>
            <button
              className="copy"
              onClick={() => {
                void navigator.clipboard?.writeText(json);
              }}
            >
              copy json
            </button>
          </div>
          <pre className="jsonblock">{json}</pre>
        </>
      ) : null}
    </>
  );
}

function Tree({ node }: { node: IRNode }) {
  return (
    <div className={`node kind-${node.kind} ${node.state === "blocked" ? "kids-state-blocked" : ""}`}>
      <div className="row">
        <span className="key">{node.label}</span>
        {node.value ? <span className="val">{node.value}</span> : null}
        {node.detail ? <span className="detail">{node.detail}</span> : null}
      </div>
      {node.children && node.children.length > 0 ? (
        <div className="children">
          {node.children.map((child, index) => (
            <Tree key={`${child.label}-${index}`} node={child} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TraceTab({ report, selected }: { report: GuardReport; selected: string | null }) {
  if (report.trace.length === 0) return <div className="empty">No execution recorded.</div>;
  return (
    <table className="data">
      <thead>
        <tr>
          <th>step</th>
          <th>operation</th>
          <th>status</th>
          <th>rev</th>
          <th>effects</th>
        </tr>
      </thead>
      <tbody>
        {report.trace.map((entry) => (
          <tr key={entry.stepId} style={entry.stepId === selected ? { background: "#151d26" } : undefined}>
            <td className="mono">{entry.stepId}</td>
            <td className="mono">{entry.op}</td>
            <td
              style={{
                color:
                  entry.status === "applied"
                    ? "var(--allow)"
                    : entry.status === "held"
                      ? "var(--review)"
                      : "var(--block)",
              }}
            >
              {entry.status}
            </td>
            <td className="mono">
              {entry.revisionBefore}→{entry.revisionAfter}
            </td>
            <td>
              {entry.effects.length === 0 ? (
                <span style={{ color: "var(--muted-2)" }}>{entry.message ?? "—"}</span>
              ) : (
                entry.effects.map((effect, index) => <EffectLine key={index} effect={effect} />)
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function short(value: Json | undefined): string {
  if (value === undefined || value === null) return "—";
  if (typeof value === "string") return value.length > 48 ? `${value.slice(0, 45)}…` : value;
  if (typeof value === "object") {
    const text = JSON.stringify(value);
    return text.length > 48 ? `${text.slice(0, 45)}…` : text;
  }
  return String(value);
}

function EffectLine({ effect }: { effect: Effect }) {
  return (
    <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--muted)" }}>
      <span style={{ color: effect.kind === "delete" ? "var(--block)" : effect.kind === "create" ? "var(--allow)" : "var(--review)" }}>
        {effect.kind}
      </span>{" "}
      {effect.target}
      {effect.path ? ` · ${effect.path}` : ""} {effect.from !== undefined ? ` ${short(effect.from)} → ${short(effect.to)}` : ""}
    </div>
  );
}

interface DiffRow {
  id: string;
  type: string;
  status: "created" | "deleted" | "updated" | "unchanged";
  changes: { path: string; from: string; to: string }[];
}

function DiffTab({ report }: { report: GuardReport }) {
  const rows = useMemo<DiffRow[]>(() => {
    const before = new Map(report.state.initial.objects.map((object) => [object.id, object]));
    const after = new Map(report.state.final.objects.map((object) => [object.id, object]));
    const out: DiffRow[] = [];

    for (const [id, object] of after) {
      const previous = before.get(id);
      if (!previous) {
        out.push({ id, type: object.type, status: "created", changes: [] });
        continue;
      }
      const changes = propertyChanges(previous, object);
      if (changes.length > 0) out.push({ id, type: object.type, status: "updated", changes });
    }
    for (const [id, object] of before) {
      if (!after.has(id)) out.push({ id, type: object.type, status: "deleted", changes: [] });
    }
    return out;
  }, [report]);

  const order = { deleted: 0, updated: 1, created: 2, unchanged: 3 };
  const sorted = [...rows].sort((a, b) => order[a.status] - order[b.status] || a.id.localeCompare(b.id));

  return (
    <>
      <p style={{ margin: "0 0 8px", fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--muted-2)" }}>
        {report.state.effects.length} effects · revision {report.state.initial.revision} → {report.state.final.revision} ·{" "}
        {report.state.final.objects.length} objects in the drawing
      </p>
      {sorted.length === 0 ? (
        <div className="empty">The drawing is unchanged.</div>
      ) : (
        <table className="data">
          <thead>
            <tr>
              <th>object</th>
              <th>type</th>
              <th>change</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr key={row.id}>
                <td className="mono">{row.id}</td>
                <td>{row.type}</td>
                <td>
                  <span
                    style={{
                      color:
                        row.status === "deleted"
                          ? "var(--block)"
                          : row.status === "created"
                            ? "var(--allow)"
                            : "var(--review)",
                    }}
                  >
                    {row.status}
                  </span>
                  {row.changes.map((change) => (
                    <div key={change.path} style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--muted-2)" }}>
                      {change.path}: {change.from} → {change.to}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function propertyChanges(before: ScirObject, after: ScirObject): { path: string; from: string; to: string }[] {
  const changes: { path: string; from: string; to: string }[] = [];
  const keys = new Set([...Object.keys(before.properties), ...Object.keys(after.properties)]);
  for (const key of keys) {
    const from = JSON.stringify(before.properties[key]);
    const to = JSON.stringify(after.properties[key]);
    if (from !== to) changes.push({ path: key, from: short(before.properties[key]), to: short(after.properties[key]) });
  }
  if (before.parent !== after.parent) {
    changes.push({ path: "parent", from: before.parent ?? "—", to: after.parent ?? "—" });
  }
  return changes;
}

function LayersTab({
  report,
  hiddenLayers,
  onToggleLayer,
}: {
  report: GuardReport;
  hiddenLayers: Set<string>;
  onToggleLayer: (name: string) => void;
}) {
  const color: Record<number, string> = { 1: "#f87171", 2: "#fbbf24", 3: "#4ade80", 4: "#67e8f9", 5: "#60a5fa", 6: "#e879f9", 7: "#c8d3e0", 8: "#65707e" };
  return (
    <table className="data">
      <thead>
        <tr>
          <th>layer</th>
          <th>ent</th>
          <th>state</th>
          <th>policy</th>
        </tr>
      </thead>
      <tbody>
        {report.drawing.layers.map((layer) => (
          <tr key={layer.name} style={{ opacity: hiddenLayers.has(layer.name) ? 0.4 : 1 }}>
            <td>
              <button onClick={() => onToggleLayer(layer.name)} style={{ fontFamily: "var(--mono)", fontSize: 10.5 }}>
                <span className="swatch" style={{ background: color[layer.colorIndex] ?? "#c8d3e0" }} />
                {layer.name}
              </button>
            </td>
            <td>{layer.entityCount}</td>
            <td>
              {layer.locked ? <span style={{ color: "var(--review)" }}>locked</span> : "open"}
              {layer.frozen ? " · frozen" : ""}
            </td>
            <td>
              {[
                layer.protected ? "protected" : "",
                layer.structural ? "structural" : "",
                layer.untrusted ? "untrusted" : "",
                layer.titleBlock ? "sign-off" : "",
              ]
                .filter(Boolean)
                .join(" · ") || "—"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ToolsTab({ report }: { report: GuardReport }) {
  return (
    <>
      <p style={{ margin: "0 0 8px", fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--muted-2)" }}>
        {report.tools.allowed.length} of {report.tools.total} catalog operations granted to {report.policy.principal}
      </p>
      <table className="data">
        <thead>
          <tr>
            <th>operation</th>
            <th>grant</th>
            <th>note</th>
          </tr>
        </thead>
        <tbody>
          {report.tools.allowed.map((name) => (
            <tr key={name}>
              <td className="mono">{name}</td>
              <td style={{ color: "var(--allow)" }}>granted</td>
              <td />
            </tr>
          ))}
          {report.tools.denied.map((item) => (
            <tr key={item.name}>
              <td className="mono">{item.name}</td>
              <td style={{ color: "var(--block)" }}>denied</td>
              <td>{item.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={{ marginTop: 10, fontSize: 11, color: "var(--muted-2)" }}>
        The same grant narrows the tool list handed to the model: a denied operation is never advertised, so the agent has
        nothing to call.
      </p>
    </>
  );
}
