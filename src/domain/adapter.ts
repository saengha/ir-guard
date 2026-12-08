import type {
  Action,
  AdapterState,
  ExecuteOutcome,
  Json,
  ObjectId,
  Operation,
  ScirObject,
  State,
  StateQuery,
  ValidationIssue,
} from "@scir/ir/types";
import { cloneJson } from "@scir/ir/normalize";
import { matchQuery } from "@scir/ir/query";
import type { Adapter } from "@scir/runtime/adapter";
import { cadCatalog } from "./catalog.ts";
import { DRAWING_ID, layerId, round } from "./model.ts";

type Props = Record<string, Json>;

function numberPair(value: Json | undefined): [number, number] {
  if (Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number") {
    return [value[0], value[1]];
  }
  return [0, 0];
}

function shift(value: Json | undefined, dx: number, dy: number): Json {
  const [x, y] = numberPair(value);
  return [round(x + dx), round(y + dy)];
}

/**
 * A DXF drawing as an editable host. Every mutation is expressed as an IR
 * operation, and the audit trail (notes, exports) lives in the same state, so
 * the guard can inspect what an agent did without reading a log file.
 */
export class CadAdapter implements Adapter {
  readonly id = "cad-dxf";
  readonly domain = "mechanical-drawing";
  private objects: ScirObject[];
  private selection: ObjectId[];
  private readonly actor: string;
  private counter = 0;

  constructor(objects: ScirObject[], options: { actor: string; selection?: ObjectId[] }) {
    this.objects = cloneJson(objects);
    this.actor = options.actor;
    this.selection = cloneJson(options.selection ?? [DRAWING_ID]);
  }

  catalog(): Operation[] {
    return cadCatalog();
  }

  snapshot(query?: StateQuery): AdapterState {
    return {
      objects: cloneJson(this.objects.filter((object) => matchQuery(object, query))),
      selection: cloneJson(this.selection),
    };
  }

  fixtures() {
    const dimension = this.objects.find((object) => object.type === "dimension");
    return {
      validAction: { action: "select", target: dimension?.id, params: {} } as Action,
      invalidAction: { action: "delete", target: DRAWING_ID, params: {} } as Action,
    };
  }

  check(action: Action, state: State): ValidationIssue[] {
    const issues: ValidationIssue[] = [];
    const target = action.target ? state.objects.find((object) => object.id === action.target) : undefined;

    if (action.action === "move_to_layer") {
      const name = action.params.layer;
      if (typeof name !== "string") {
        issues.push({ code: "invalid_params", message: "layer must be a string", path: "layer" });
      } else if (!state.objects.some((object) => object.type === "layer" && object.properties.name === name)) {
        issues.push({ code: "unknown_layer", message: `Layer "${name}" is not in the drawing`, path: "layer" });
      }
    }

    if (action.action === "set_dimension_value") {
      const value = action.params.value;
      if (typeof value === "number" && (!Number.isFinite(value) || value <= 0)) {
        issues.push({ code: "invalid_dimension", message: "Dimension value must be positive", path: "value" });
      }
    }

    if (action.action === "export_drawing" && target && target.type !== "drawing") {
      issues.push({ code: "type_mismatch", message: "export_drawing targets the drawing", path: "target" });
    }

    return issues;
  }

  inverse(action: Action, before: State): Action | undefined {
    const object = action.target ? before.objects.find((item) => item.id === action.target) : undefined;
    switch (action.action) {
      case "move_entity": {
        const dx = Number(action.params.dx ?? 0);
        const dy = Number(action.params.dy ?? 0);
        return action.target ? { action: "move_entity", target: action.target, params: { dx: -dx, dy: -dy } } : undefined;
      }
      case "move_to_layer":
        return object && action.target
          ? { action: "move_to_layer", target: action.target, params: { layer: String(object.properties.layer ?? "0") } }
          : undefined;
      case "set_dimension_value":
        return object && action.target
          ? {
              action: "set_dimension_value",
              target: action.target,
              params: { value: Number(object.properties.measurement ?? 0) },
            }
          : undefined;
      case "update_text":
        return object && action.target
          ? { action: "update_text", target: action.target, params: { value: String(object.properties.text ?? "") } }
          : undefined;
      case "set_layer_locked":
        return object && action.target
          ? {
              action: "set_layer_locked",
              target: action.target,
              params: { value: object.properties.locked === true },
            }
          : undefined;
      default:
        // Notes, exports and deletions cannot be rebuilt from the catalog.
        return undefined;
    }
  }

  restore(state: AdapterState): void {
    this.objects = cloneJson(state.objects);
    this.selection = cloneJson(state.selection);
  }

  execute(action: Action, state: State): ExecuteOutcome {
    void state;
    switch (action.action) {
      case "move_entity":
        this.translate(action.target!, Number(action.params.dx ?? 0), Number(action.params.dy ?? 0));
        break;
      case "move_to_layer": {
        const object = this.object(action.target!);
        const name = String(action.params.layer);
        object.properties.layer = name;
        object.parent = layerId(name);
        break;
      }
      case "set_dimension_value": {
        const object = this.object(action.target!);
        object.properties.measurement = round(Number(action.params.value));
        break;
      }
      case "update_text": {
        const object = this.object(action.target!);
        const value = String(action.params.value);
        object.properties.text = value;
        object.properties.chars = value.length;
        break;
      }
      case "set_layer_locked":
        this.object(action.target!).properties.locked = action.params.value === true;
        break;
      case "annotate": {
        const target = this.object(action.target!);
        const id = `note_${target.id}_${++this.counter}`;
        this.objects.push({
          id,
          type: "note",
          parent: target.id,
          properties: {
            text: String(action.params.text ?? ""),
            author: this.actor,
            seq: this.counter,
            layer: String(target.properties.layer ?? ""),
          },
        });
        break;
      }
      case "export_drawing": {
        const id = `export_${++this.counter}`;
        this.objects.push({
          id,
          type: "export",
          parent: DRAWING_ID,
          properties: {
            destination: String(action.params.destination ?? ""),
            format: String(action.params.format ?? ""),
            actor: this.actor,
            seq: this.counter,
            entities: Number(this.object(DRAWING_ID).properties.entityCount ?? 0),
          },
        });
        break;
      }
      case "select":
        this.selection = action.target ? [action.target] : [];
        break;
      case "set_locked":
        this.object(action.target!).properties.locked = action.params.value === true;
        break;
      case "delete":
        this.objects = this.objects.filter((object) => object.id !== action.target);
        this.selection = this.selection.filter((id) => id !== action.target);
        break;
      default:
        throw new Error(`CadAdapter cannot execute "${action.action}"`);
    }
    return {};
  }

  private object(id: string): ScirObject {
    const found = this.objects.find((item) => item.id === id);
    if (!found) throw new Error(`Missing object ${id}`);
    return found;
  }

  private translate(id: string, dx: number, dy: number): void {
    const object = this.object(id);
    const properties = object.properties as Props;
    const dxr = round(dx);
    const dyr = round(dy);

    switch (object.type) {
      case "line":
        properties.a = shift(properties.a, dxr, dyr);
        properties.b = shift(properties.b, dxr, dyr);
        break;
      case "circle":
      case "arc":
        properties.center = shift(properties.center, dxr, dyr);
        break;
      case "polyline":
        properties.points = (Array.isArray(properties.points) ? (properties.points as Json[]) : []).map((point) =>
          shift(point, dxr, dyr),
        );
        break;
      case "text":
        properties.at = shift(properties.at, dxr, dyr);
        break;
      case "dimension":
        properties.p1 = shift(properties.p1, dxr, dyr);
        properties.p2 = shift(properties.p2, dxr, dyr);
        properties.dimLine = shift(properties.dimLine, dxr, dyr);
        properties.textAt = shift(properties.textAt, dxr, dyr);
        break;
      default:
        throw new Error(`Cannot translate ${object.type}`);
    }
  }
}
