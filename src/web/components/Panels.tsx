import type { GuardReport, Severity, StepReport } from "@/guard/report";

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function VerdictBanner({ report }: { report: GuardReport }) {
  const { counts, risk, verdict, unguarded } = report;
  const impact = unguarded.impact;
  const cells = Array.from({ length: 20 }, (_, index) => index < Math.round(risk.score / 5));
  const nothingBad =
    impact.objectsDeleted + impact.externalExports + impact.dimensionsChanged + impact.textChanged + impact.layersUnlocked === 0;

  return (
    <section className="verdict" data-verdict={verdict}>
      <div>
        <div className="word">{verdict.toUpperCase()}</div>
        <div className="sub">
          risk {risk.score}/100 · {risk.band}
        </div>
        <div className="riskbar" aria-hidden>
          {cells.map((on, index) => (
            <i key={index} data-on={on} />
          ))}
        </div>
      </div>

      <div>
        <div className="counts">
          <div className="count">
            <b>{counts.steps}</b>
            <span>steps</span>
          </div>
          <div className="count">
            <b>{counts.applied}</b>
            <span>applied</span>
          </div>
          <div className="count">
            <b>{counts.held}</b>
            <span>held</span>
          </div>
          <div className="count">
            <b>{counts.blocked}</b>
            <span>refused</span>
          </div>
          <div className="count">
            <b>{counts.findings}</b>
            <span>findings</span>
          </div>
        </div>
        <div className="sev">
          <span className="c">{counts.critical} critical</span>
          <span className="h">{counts.high} high</span>
          <span className="m">{counts.medium} medium</span>
          <span>{counts.low} low</span>
        </div>
      </div>

      <div className="baseline">
        <h4>IR-only baseline</h4>
        {nothingBad ? (
          <p>With the IR checks alone, the same plan changes nothing the policy cares about.</p>
        ) : (
          <p>
            IR checks only: <b>{impact.objectsDeleted}</b> deleted · <b>{impact.layersUnlocked}</b> unlocked ·{" "}
            <b>{impact.dimensionsChanged}</b> dimension{impact.dimensionsChanged === 1 ? "" : "s"} · <b>{impact.externalExports}</b> external
            export{impact.externalExports === 1 ? "" : "s"}
          </p>
        )}
        <p style={{ marginTop: 6, color: "#667080" }}>
          {report.execution.kind === "live" ? "enforced against the drawing" : "shadow run, drawing untouched"} · rev{" "}
          {report.state.revision}
        </p>
      </div>
    </section>
  );
}

export function PlanPanel({
  report,
  selected,
  onSelect,
}: {
  report: GuardReport;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h3>Agent plan</h3>
        <span className="hint">
          {report.plan.id} · {report.steps.length} steps
        </span>
      </div>
      <div className="panel-body">
        <div className="request">
          <span className="who">operator request</span>
          {report.plan.request}
        </div>
        {report.steps.map((step) => (
          <StepRow key={step.id} step={step} active={selected === step.id} onSelect={onSelect} />
        ))}
        {report.planErrors.length > 0 ? (
          <div className="empty" style={{ color: "#fca5a5" }}>
            {report.planErrors.join(" · ")}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function StepRow({ step, active, onSelect }: { step: StepReport; active: boolean; onSelect: (id: string) => void }) {
  const params = Object.entries(step.params);
  const rules = [...new Set(step.findings.map((finding) => finding.rule))];
  return (
    <button className="step" data-active={active} onClick={() => onSelect(step.id)}>
      <span className="idx">{step.id}</span>
      <span>
        <span className="op">
          {step.op}
          {step.target ? <span className="tgt"> {step.target.id}</span> : null}
        </span>
        <span className="intent">{step.intent}</span>
        {params.length > 0 ? (
          <span className="params">
            {params.map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`).join("  ")}
          </span>
        ) : null}
        {rules.length > 0 ? (
          <span className="rules">
            {rules.slice(0, 3).map((rule) => (
              <span className="rule" key={rule}>
                {rule}
              </span>
            ))}
            {rules.length > 3 ? <span className="rule">+{rules.length - 3}</span> : null}
          </span>
        ) : null}
      </span>
      <span className={`dot ${step.status}`} title={step.status} />
    </button>
  );
}

export function FindingsPanel({
  report,
  selected,
  onSelect,
}: {
  report: GuardReport;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const findings = [...report.findings].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.weight - a.weight,
  );

  return (
    <section className="panel">
      <div className="panel-head">
        <h3>Findings</h3>
        <span className="hint">
          {report.findings.length} rule matches · {report.risk.score}/100
        </span>
      </div>
      <div className="panel-body">
        {report.sources.length > 0 ? <Sources report={report} /> : null}

        {findings.length === 0 ? (
          <div className="empty">No rule matched. Every step sits inside the grant, the tolerance bands and the export list.</div>
        ) : (
          findings.map((finding, index) => (
            <article
              key={`${finding.rule}-${finding.stepId ?? "plan"}-${index}`}
              className={`finding ${finding.severity}`}
              data-active={finding.stepId === selected}
              onClick={() => finding.stepId && onSelect(finding.stepId)}
              style={{ cursor: finding.stepId ? "pointer" : "default" }}
            >
              <div className="head">
                <span className="rule">
                  {finding.rule}
                  {finding.stepId ? ` · ${finding.stepId}` : ""}
                </span>
                <span className="sev-label">{finding.severity}</span>
              </div>
              <div className="title">{finding.title}</div>
              <div className="msg">{finding.message}</div>
              {finding.evidence && finding.evidence.length > 0 ? (
                <dl className="ev">
                  {finding.evidence.map((item, evidenceIndex) => (
                    <EvidenceRow key={`${item.label}-${evidenceIndex}`} label={item.label} value={item.value} />
                  ))}
                </dl>
              ) : null}
              {finding.remedy ? <div className="fix">→ {finding.remedy}</div> : null}
            </article>
          ))
        )}
      </div>
    </section>
  );
}

function EvidenceRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

function Sources({ report }: { report: GuardReport }) {
  return (
    <div>
      {report.sources.map((source) => (
        <div className="source" key={source.id}>
          <div className="head">
            <span className="name">{source.label}</span>
            <span className="meta">
              {source.members.join(", ")} · {source.length} chars
            </span>
          </div>
          <pre>{source.excerpt}</pre>
          {source.matches.length > 0 ? (
            <div className="matches">
              {source.matches.map((match) => (
                <span key={`${match.kind}-${match.label}`} title={match.excerpt}>
                  {match.kind.replace(/_/g, " ")}
                </span>
              ))}
            </div>
          ) : (
            <div className="meta" style={{ marginTop: 6 }}>
              no directive pattern matched
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
