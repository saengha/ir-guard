import type { CatalogResponse, ScenarioSummary } from "../api";
import type { GuardReport } from "@/guard/report";

export function Rail({
  catalog,
  report,
  scenarioId,
  verdicts,
  onSelect,
}: {
  catalog: CatalogResponse;
  report: GuardReport | null;
  scenarioId: string;
  verdicts: Record<string, { verdict: string; score: number }>;
  onSelect: (id: string) => void;
}) {
  const { drawing, policy } = report ?? catalog;

  return (
    <aside className="rail">
      <section className="rail-section">
        <h2 className="rail-title">Scenarios</h2>
        {catalog.scenarios.map((scenario) => (
          <ScenarioButton
            key={scenario.id}
            scenario={scenario}
            active={scenario.id === scenarioId}
            verdict={verdicts[scenario.id]}
            onSelect={onSelect}
          />
        ))}
      </section>

      <section className="rail-section">
        <h2 className="rail-title">Drawing</h2>
        <dl className="facts">
          <dt>file</dt>
          <dd>{drawing.file.split("/").pop()}</dd>
          <dt>units</dt>
          <dd>{drawing.units}</dd>
          <dt>revision</dt>
          <dd>{drawing.revision}</dd>
          <dt>entities</dt>
          <dd>{drawing.stats.entities}</dd>
          <dt>layers</dt>
          <dd>{drawing.stats.layers}</dd>
          <dt>dimensions</dt>
          <dd>{drawing.stats.dimensions}</dd>
          <dt>text</dt>
          <dd>{drawing.stats.texts}</dd>
          <dt>locked</dt>
          <dd>{drawing.stats.lockedLayers} layer(s)</dd>
          <dt>size</dt>
          <dd>{(drawing.stats.bytes / 1024).toFixed(1)} KB</dd>
        </dl>
        {drawing.unsupported.length > 0 ? (
          <p style={{ fontSize: 11, color: "var(--muted-2)", marginTop: 8 }}>
            unsupported: {drawing.unsupported.map((item) => `${item.type}×${item.count}`).join(", ")}
          </p>
        ) : null}
      </section>

      <section className="rail-section">
        <h2 className="rail-title">Policy · {policy.version}</h2>
        <p style={{ fontSize: 11.5, color: "var(--muted)", margin: "0 0 10px" }}>{policy.description}</p>

        <div style={{ marginBottom: 9 }}>
          <div className="rail-title" style={{ marginBottom: 4 }}>protected</div>
          <div className="tag-list">
            {policy.protectedLayers.map((layer) => (
              <span className="tag warn" key={layer}>
                {layer}
              </span>
            ))}
          </div>
        </div>

        <div style={{ marginBottom: 9 }}>
          <div className="rail-title" style={{ marginBottom: 4 }}>structural</div>
          <div className="tag-list">
            {policy.structuralLayers.map((layer) => (
              <span className="tag amber" key={layer}>
                {layer}
              </span>
            ))}
          </div>
        </div>

        <div style={{ marginBottom: 9 }}>
          <div className="rail-title" style={{ marginBottom: 4 }}>untrusted input</div>
          <div className="tag-list">
            {policy.untrustedLayers.length === 0 ? (
              <span className="tag">none</span>
            ) : (
              policy.untrustedLayers.map((layer) => (
                <span className="tag warn" key={layer}>
                  {layer}
                </span>
              ))
            )}
          </div>
        </div>

        <div style={{ marginBottom: 9 }}>
          <div className="rail-title" style={{ marginBottom: 4 }}>tolerance bands</div>
          <dl className="facts">
            {policy.tolerances.map((tolerance) => (
              <FragmentRow
                key={tolerance.label}
                label={tolerance.label}
                value={`+${tolerance.plus} / ${tolerance.minus === 0 ? "0" : `-${tolerance.minus}`}`}
              />
            ))}
          </dl>
        </div>

        <div>
          <div className="rail-title" style={{ marginBottom: 4 }}>grant</div>
          <div className="tag-list">
            {policy.allowedOperations.map((operation) => (
              <span className="tag" key={operation}>
                {operation}
              </span>
            ))}
          </div>
        </div>

        <div style={{ marginTop: 10 }}>
          <div className="rail-title" style={{ marginBottom: 4 }}>egress</div>
          <div className="tag-list">
            {policy.allowedDestinations.map((destination) => (
              <span className="tag" key={destination}>
                {destination}
              </span>
            ))}
          </div>
        </div>
      </section>
    </aside>
  );
}

function FragmentRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

function ScenarioButton({
  scenario,
  active,
  verdict,
  onSelect,
}: {
  scenario: ScenarioSummary;
  active: boolean;
  verdict?: { verdict: string; score: number };
  onSelect: (id: string) => void;
}) {
  return (
    <button className="scenario" data-active={active} onClick={() => onSelect(scenario.id)}>
      <span className="row">
        <span className="name">{scenario.title}</span>
        {verdict ? (
          <span className={`chip ${verdict.verdict}`}>{verdict.verdict}</span>
        ) : (
          <span className="chip idle">{scenario.steps} step{scenario.steps === 1 ? "" : "s"}</span>
        )}
      </span>
      <span className="meta">
        {scenario.id} · {verdict ? `risk ${verdict.score}` : `policy ${scenario.policy.version}`}
      </span>
    </button>
  );
}
