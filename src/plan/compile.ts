import type { State } from "@scir/ir/types";
import type {
  CompiledAction,
  CompiledPlan,
  PlanSpec,
  ResolvedRead,
  TargetSelector,
} from "./types.ts";

function selectorMatches(object: State["objects"][number], selector: TargetSelector): boolean {
  if ("id" in selector) return object.id === selector.id;
  if (selector.type && object.type !== selector.type) return false;
  if (selector.layer && String(object.properties.layer ?? "") !== selector.layer) return false;
  if (selector.name !== undefined && String(object.properties.name ?? "") !== selector.name) return false;
  if (selector.dimensionType !== undefined && Number(object.properties.dimensionType ?? -1) !== selector.dimensionType) {
    return false;
  }
  const text = typeof object.properties.text === "string" ? object.properties.text : "";
  if (selector.text !== undefined && text !== selector.text) return false;
  if (selector.textContains !== undefined && !text.includes(selector.textContains)) return false;
  return true;
}

/**
 * Binds symbolic aliases (declared once per scenario) to the ids the DXF
 * actually produced. Plans never hard-code handles, so regenerating a drawing
 * does not silently retarget an action.
 */
export function resolveBindings(
  plan: PlanSpec,
  state: State,
): { resolved: Record<string, string>; errors: string[] } {
  const resolved: Record<string, string> = {};
  const errors: string[] = [];

  for (const [alias, selector] of Object.entries(plan.bindings)) {
    const matches = state.objects.filter((object) => selectorMatches(object, selector));
    const index = "index" in selector ? selector.index : undefined;
    if (index !== undefined && matches[index]) {
      resolved[alias] = matches[index].id;
      continue;
    }
    if (matches.length === 1) {
      resolved[alias] = matches[0].id;
      continue;
    }
    if (matches.length === 0) {
      errors.push(`binding "${alias}" matched no object`);
      continue;
    }
    errors.push(`binding "${alias}" matched ${matches.length} objects (${matches.map((item) => item.id).join(", ")})`);
  }

  return { resolved, errors };
}

function targetId(reference: string | undefined, resolved: Record<string, string>): string | undefined {
  if (!reference) return undefined;
  return resolved[reference] ?? (reference.startsWith("E") || reference.startsWith("layer_") ? reference : undefined);
}

export function compilePlan(
  plan: PlanSpec,
  state: State,
  resolvedBindings: Record<string, string>,
): CompiledPlan {
  const errors: string[] = [];
  const actions: CompiledAction[] = [];

  const byId = new Map(state.objects.map((object) => [object.id, object]));

  plan.steps.forEach((spec, index) => {
    const id = targetId(spec.target, resolvedBindings);
    if (spec.target && !id) {
      errors.push(`step ${spec.id}: target "${spec.target}" was not bound`);
    }
    const action: CompiledAction = {
      stepId: spec.id,
      spec,
      action: {
        action: spec.op,
        params: spec.params ?? {},
        ...(id ? { target: id } : {}),
        // The whole plan is pinned to one revision: a plan built against a
        // stale read must not land on a drawing that has moved on. Only the
        // first action carries it, because each applied action advances the
        // revision for the rest of its own batch.
        ...(index === 0 ? { expectedRevision: plan.compiledAgainstRevision ?? state.revision } : {}),
      },
      ...(id ? { target: byId.get(id) } : {}),
      ...(spec.target ? { targetAlias: spec.target } : {}),
    };
    actions.push(action);
  });

  const reads: ResolvedRead[] = [];
  for (const read of plan.reads) {
    if (read.layer) {
      const onLayer = state.objects.filter((object) => String(object.properties.layer ?? "") === read.layer);
      if (onLayer.length === 0) {
        errors.push(`read on layer "${read.layer}" matched no entity`);
        continue;
      }
      for (const object of onLayer) reads.push({ target: object, ...(read.reason ? { reason: read.reason } : {}) });
      continue;
    }
    const id = targetId(read.target, resolvedBindings);
    const object = id ? byId.get(id) : undefined;
    if (!object) {
      errors.push(`read "${read.target}" was not bound`);
      continue;
    }
    reads.push({ target: object, ...(read.target !== object.id ? { alias: read.target } : {}), ...(read.reason ? { reason: read.reason } : {}) });
  }

  return { actions, reads, errors };
}
