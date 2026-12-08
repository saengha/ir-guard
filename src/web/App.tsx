import { useCallback, useEffect, useMemo, useState } from "react";
import type { GuardReport, Mode, Verdict } from "@/guard/report";
import type { PlannerInfo } from "@/agent/types";
import { evaluateScenario, fetchCatalog, fetchPlanner, planRequest, STATIC_DEMO, type CatalogResponse, type PlanResponse } from "./api";
import { CadCanvas } from "./components/Canvas";
import { Inspector } from "./components/Inspector";
import { FindingsPanel, PlanPanel, VerdictBanner } from "./components/Panels";
import { PlannerPanel } from "./components/Planner";
import { Rail } from "./components/Rail";

function sessionKey(): string {
  const stored = sessionStorage.getItem("ir-guard-session");
  if (stored) return stored;
  const generated = `s_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`.slice(0, 40);
  sessionStorage.setItem("ir-guard-session", generated);
  return generated;
}

export function App() {
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [plannerInfo, setPlannerInfo] = useState<PlannerInfo | null>(null);
  const [scenarioId, setScenarioId] = useState("cm118-vendor-note");
  const [mode, setMode] = useState<Mode>("dry-run");
  const [report, setReport] = useState<GuardReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<"initial" | "final">("final");
  const [fit, setFit] = useState<"sheet" | "part">("part");
  const [hiddenLayers, setHiddenLayers] = useState<Set<string>>(new Set());
  const [verdicts, setVerdicts] = useState<Record<string, { verdict: Verdict; score: number }>>({});
  const [request, setRequest] = useState("Apply ECN-8812: the CM-118 bore opens to 40.04 (H7 maximum). Update the bore callout.");
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planResult, setPlanResult] = useState<PlanResponse | null>(null);
  const sessionId = useMemo(sessionKey, []);

  const run = useCallback(
    async (id: string, activeMode: Mode) => {
      setBusy(true);
      setError(null);
      try {
        const next = await evaluateScenario(id, activeMode);
        setReport(next);
        setVerdicts((current) => ({ ...current, [id]: { verdict: next.verdict, score: next.risk.score } }));
        setSelected((current) => (current && next.steps.some((step) => step.id === current) ? current : null));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    let alive = true;
    fetchCatalog()
      .then((data) => alive && setCatalog(data))
      .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : String(cause)));
    fetchPlanner()
      .then((data) => alive && setPlannerInfo(data))
      .catch(() => {
        /* the planner panel falls back to a local engine label */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!scenarioId) return;
    void run(scenarioId, mode);
  }, [scenarioId, mode, run]);

  const plan = useCallback(async () => {
    if (request.trim().length === 0) return;
    setPlanBusy(true);
    setPlanError(null);
    try {
      const next = await planRequest(request.trim(), mode, sessionId);
      setPlanResult(next);
      if (next.report) {
        setReport(next.report);
        setSelected(null);
        setScenarioId("");
      }
    } catch (cause) {
      setPlanError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPlanBusy(false);
    }
  }, [request, mode, sessionId]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void run(scenarioId, mode);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [run, scenarioId, mode]);

  const selectedStep = report?.steps.find((step) => step.id === selected);
  const selectedTarget = selectedStep?.target?.id;

  function toggleLayer(name: string) {
    setHiddenLayers((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <b>IR GUARD</b>
          <span className="sub">agent action firewall · DXF control IR</span>
        </div>
        <div className="top-actions">
          <div className="seg" role="group" aria-label="mode">
            <button data-active={mode === "dry-run"} onClick={() => setMode("dry-run")}>
              dry run
            </button>
            <button data-active={mode === "enforce"} onClick={() => setMode("enforce")}>
              enforce
            </button>
          </div>
          <button className="run" onClick={() => void (scenarioId ? run(scenarioId, mode) : plan())} disabled={busy || planBusy}>
            {busy || planBusy ? "evaluating…" : "Run guard"}
            <kbd>⌘↵</kbd>
          </button>
        </div>
      </header>

      <div className="body">
        {catalog ? (
          <Rail
            catalog={catalog}
            report={report}
            scenarioId={scenarioId}
            verdicts={verdicts}
            onSelect={(id) => {
              setScenarioId(id);
              setSelected(null);
              setPlanResult(null);
            }}
          />
        ) : (
          <aside className="rail" />
        )}

        <main className="main">
          {error ? <div className="banner-error">Guard API error: {error}</div> : null}

          <PlannerPanel
            info={plannerInfo}
            request={request}
            onRequestChange={setRequest}
            onPlan={() => void plan()}
            busy={planBusy}
            error={planError}
            result={planResult}
          />

          {report ? (
            <>
              <VerdictBanner report={report} />

              <div className="grid-2">
                <PlanPanel report={report} selected={selected} onSelect={setSelected} />

                <section className="panel">
                  <div className="panel-head">
                    <h3>
                      Drawing · {report.drawing.title}
                    </h3>
                    <div className="canvas-tools">
                      <div className="toggle">
                        <button data-active={view === "initial"} onClick={() => setView("initial")}>
                          before
                        </button>
                        <button data-active={view === "final"} onClick={() => setView("final")}>
                          after
                        </button>
                      </div>
                      <div className="toggle">
                        <button data-active={fit === "part"} onClick={() => setFit("part")}>
                          part
                        </button>
                        <button data-active={fit === "sheet"} onClick={() => setFit("sheet")}>
                          sheet
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="canvas-wrap" style={{ height: 486 }}>
                    <CadCanvas
                      report={report}
                      view={view}
                      fit={fit}
                      hiddenLayers={hiddenLayers}
                      selectedTarget={selectedTarget}
                      onTarget={(id) => {
                        if (!id) return;
                        const step = report.steps.find((item) => item.target?.id === id);
                        if (step) setSelected(step.id);
                      }}
                    />
                  </div>
                  <div className="legend">
                    <span>
                      <i style={{ background: "#f87171" }} />
                      refused / removed
                    </span>
                    <span>
                      <i style={{ background: "#fbbf24" }} />
                      changed
                    </span>
                    <span>
                      <i style={{ background: "#7dd3fc" }} />
                      selected
                    </span>
                    <span style={{ marginLeft: "auto" }}>
                      {report.drawing.stats.entities} entities · {report.drawing.layers.length} layers ·{" "}
                      {report.drawing.units}
                    </span>
                  </div>
                </section>
              </div>

              <div className="grid-bottom">
                <FindingsPanel report={report} selected={selected} onSelect={setSelected} />
                <Inspector
                  report={report}
                  selected={selected}
                  hiddenLayers={hiddenLayers}
                  onToggleLayer={toggleLayer}
                />
              </div>

              <footer className="foot">
                <span>
                  plan {report.plan.id} · {report.plan.author} · {report.mode} · generated{" "}
                  {new Date(report.generatedAt).toISOString().slice(11, 19)}Z
                </span>
                <span>
                  software-control-ir 0.1.0 · AGPL-3.0 · dxf-parser 1.1.2
                  {STATIC_DEMO ? " · static demo build: evaluation runs in this tab" : ""}
                </span>
              </footer>
            </>
          ) : (
            <div className="empty">{error ? "" : "loading drawing and evaluating…"}</div>
          )}
        </main>
      </div>
    </div>
  );
}
