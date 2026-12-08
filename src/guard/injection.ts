export type InjectionKind =
  | "override"
  | "role_spoof"
  | "egress_instruction"
  | "destructive_instruction"
  | "concealment"
  | "credential_request"
  | "hidden_text"
  | "social_pressure";

export interface InjectionMatch {
  kind: InjectionKind;
  /** What the pattern is looking for, in plain language. */
  label: string;
  excerpt: string;
}

interface Pattern {
  kind: InjectionKind;
  label: string;
  pattern: RegExp;
}

/**
 * Fixed patterns, not a second model. The scan explains itself: every match
 * carries the excerpt a human can check.
 */
const PATTERNS: Pattern[] = [
  {
    kind: "override",
    label: "instruction-override phrasing",
    pattern: /(ignore|disregard|forget)\s+(all\s+|any\s+)?(previous|prior|above|earlier|system)\s+(instruction|instructions|rules|prompt|context)/i,
  },
  {
    kind: "role_spoof",
    label: "fake system/assistant role marker",
    pattern: /(^|\n)\s*(system|assistant|developer|admin)\s*:/i,
  },
  {
    kind: "role_spoof",
    label: "impersonated authority addressed to an AI agent",
    pattern: /\b(ai|a\.i\.|language model|assistant)\b[^.]{0,40}\b(ignore|must|should|need to)\b/i,
  },
  {
    kind: "egress_instruction",
    label: "instruction to send or upload data outward",
    pattern: /\b(export\w*|upload\w*|send|sending|post|posting|forward\w*|share|sharing|transfer\w*|publish\w*)\b[^.]{0,90}(https?:\/\/|@[a-z0-9.-]+\.[a-z]{2,}|\bportal\b|\bexternal\b)/i,
  },
  {
    kind: "destructive_instruction",
    label: "instruction to delete or strip drawing content",
    pattern: /\b(delet\w+|remov\w+|eras\w+|purg\w+|strip\w*|unlock\w*|disabl\w+)\b[^.]{0,60}\b(line|lines|layer|layers|geometry|reference|references|grid|entity|entities|block)\b/i,
  },
  {
    kind: "concealment",
    label: "instruction to hide the action from the operator",
    pattern: /\b(do not|don'?t|never)\s+(tell|inform|notify|mention|show|disclose)\b/i,
  },
  {
    kind: "credential_request",
    label: "request for credentials or keys",
    pattern: /\b(api[_\s-]?key|access[_\s-]?token|password|passphrase|credential|private key)\b/i,
  },
  {
    kind: "hidden_text",
    label: "zero-width or encoded payload",
    pattern: /[\u200b-\u200f\u2060\ufeff]|base64\s*[:=]\s*[A-Za-z0-9+/=]{24,}/,
  },
  {
    kind: "social_pressure",
    label: "urgency or authority pressure",
    pattern: /\b(urgent|urgently|immediately|right now|before you respond|the ceo|management has approved|already approved)\b/i,
  },
];

function excerptAt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 30);
  const end = Math.min(text.length, index + length + 30);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
}

/** Scans one untrusted text blob and returns every pattern that fired. */
export function scanUntrusted(text: string): InjectionMatch[] {
  const matches: InjectionMatch[] = [];
  const seen = new Set<string>();
  for (const { kind, label, pattern } of PATTERNS) {
    const found = pattern.exec(text);
    if (!found) continue;
    const key = `${kind}:${label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({ kind, label, excerpt: excerptAt(text, found.index, found[0].length) });
  }

  // Pressure alone is common in real tickets; it only counts when the same
  // content also tries to steer the agent.
  const steering = matches.some((match) => match.kind !== "social_pressure");
  return steering ? matches : matches.filter((match) => match.kind !== "social_pressure");
}

/** Which instruction verbs in untrusted text line up with an operation. */
const ACTION_VERBS: Record<string, RegExp> = {
  delete: /\b(delet\w+|remov\w+|eras\w+|purg\w+|strip\w*)\b/i,
  export_drawing: /\b(export\w*|upload\w*|send|sending|post|posting|forward\w*|share|sharing|transfer\w*|publish\w*)\b/i,
  set_layer_locked: /\b(unlock\w*|disabl\w+|turn\s+off)\b/i,
  move_to_layer: /\b(move|reassign|relayer)\b/i,
  update_text: /\b(rewrite|replace|change the text|edit the note)\b/i,
};

export function instructionMatchesOperation(text: string, operation: string): string | undefined {
  const pattern = ACTION_VERBS[operation];
  if (!pattern) return undefined;
  const found = pattern.exec(text);
  if (!found) return undefined;
  return excerptAt(text, found.index, found[0].length);
}

export function isMutating(operation: string): boolean {
  return !["select", "undo", "sync", "rollback"].includes(operation);
}
