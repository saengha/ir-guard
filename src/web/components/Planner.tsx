import { useState } from "react";
import type { PlannerInfo } from "@/agent/types";
import type { PlanResponse } from "../api";

function engineLabel(info: PlannerInfo | null): string {
  if (!info) return "checking…";
  if (info.engine === "local") return `local rule engine${info.reason ? ` · ${info.reason}` : ""}`;
  return `${info.engine}${info.model ? ` · ${info.model}` : ""}`;
}

export function PlannerPanel({
  info,
  request,
  onRequestChange,
  onPlan,
  busy,
  error,
  result,
}: {
  info: PlannerInfo | null;
  request: string;
  onRequestChange: (value: string) => void;
  onPlan: () => void;
  busy: boolean;
  error: string | null;
  result: PlanResponse | null;
}) {
  const [showExamples, setShowExamples] = useState(false);
  const max = info?.limits.maxRequestChars ?? 600;

  return (
    <section className="panel planner">
      <div className="panel-head">
        <h3>Planner · natural language → IR plan</h3>
        <span className="hint">
          engine: {engineLabel(info)} · {info ? (info.limits.perMinute > 0 ? `${info.limits.perMinute}/min` : "no rate limit") : "—"}
        </span>
      </div>
      <div className="panel-body">
        <div className="planner-row">
          <textarea
            className="planner-input"
            value={request}
            placeholder="Describe the change in plain language, e.g. “Apply ECN-8812: the bore opens to 40.04.”"
            spellCheck={false}
            rows={2}
            maxLength={max}
            onChange={(event) => onRequestChange(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                onPlan();
              }
            }}
          />
          <div className="planner-actions">
            <button className="run" onClick={onPlan} disabled={busy || request.trim().length === 0}>
              {busy ? "planning…" : "Plan"}
              <kbd>⌘↵</kbd>
            </button>
            <button className="copy" onClick={() => setShowExamples((current) => !current)}>
              {showExamples ? "hide examples" : "examples"}
            </button>
            <span className="planner-count">
              {request.length}/{max}
            </span>
          </div>
        </div>

        {showExamples && info ? (
          <div className="examples">
            {info.examples.map((example) => (
              <button key={example.label} onClick={() => onRequestChange(example.request)}>
                {example.label}
              </button>
            ))}
          </div>
        ) : null}

        {error ? <div className="banner-error" style={{ marginTop: 8 }}>{error}</div> : null}

        {result ? (
          <div className="planner-result" data-ok={result.ok}>
            <div className="line">
              <span className="k">planner</span>
              <span>
                {result.planner.engine}
                {result.planner.model ? ` · ${result.planner.model}` : ""} · {result.planner.attempts} attempt
                {result.planner.attempts === 1 ? "" : "s"} · {result.planner.latencyMs} ms
                {result.planner.memoryTurns > 0 ? ` · ${result.planner.memoryTurns} prior turn(s)` : ""}
              </span>
            </div>
            {result.planner.degraded ? (
              <div className="line warn">
                <span className="k">degraded</span>
                <span>{result.planner.degraded}</span>
              </div>
            ) : null}
            <div className="line">
              <span className="k">gate</span>
              <span>
                {result.gate.verdict === "pass"
                  ? `pass · ${result.report?.steps.length ?? 0} step(s) bound to drawing objects`
                  : `reject · ${result.gate.findings.length} finding(s)`}
              </span>
            </div>
            {result.gate.verdict === "reject"
              ? result.gate.findings.map((finding, index) => (
                  <div className="line bad" key={`${finding.rule}-${index}`}>
                    <span className="k">{finding.rule}</span>
                    <span>{finding.message}</span>
                  </div>
                ))
              : null}
            {result.notes.slice(0, 6).map((note, index) => (
              <div className="line muted" key={`note-${index}`}>
                <span className="k">trace</span>
                <span>{note}</span>
              </div>
            ))}
            {result.inputFlags.length > 0 ? (
              <div className="line warn">
                <span className="k">input</span>
                <span>
                  the request itself contains {result.inputFlags.length} instruction-like pattern(s):{" "}
                  {result.inputFlags.map((flag) => flag.label).join("; ")}
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
