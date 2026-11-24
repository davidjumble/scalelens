/**
 * Scalelens configuration: types, defaults, validation and merging.
 * "Load" means messages per Lambda invocation (the SQS batch size).
 */

export interface ScalelensConfig {
  loadLevels: number[];
  defaultLoad: number;
  downstream: { rateLimitRps: number; p99LatencyMs: number };
  lambda: { timeoutMs: number };
  defaultHttpTimeoutMs: number;
}

/** A config layer where every field is optional (the file, or VS Code settings). */
export interface PartialConfig {
  loadLevels?: number[];
  defaultLoad?: number;
  downstream?: { rateLimitRps?: number; p99LatencyMs?: number };
  lambda?: { timeoutMs?: number };
  defaultHttpTimeoutMs?: number;
}

export const DEFAULT_CONFIG: Readonly<ScalelensConfig> = Object.freeze({
  loadLevels: [10, 100, 1000, 10000],
  defaultLoad: 100,
  downstream: { rateLimitRps: 100, p99LatencyMs: 300 },
  lambda: { timeoutMs: 30000 },
  defaultHttpTimeoutMs: 5000,
});

export type ValidationResult =
  | { ok: true; value: PartialConfig }
  | { ok: false; errors: string[] };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isPositiveNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/**
 * Checks an already-parsed config object. Unknown keys are errors (they are almost
 * always typos like "downStream"), except "$schema".
 */
export function validateConfig(raw: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Config must be a JSON object.'] };
  }

  const known = new Set(['$schema', 'loadLevels', 'defaultLoad', 'downstream', 'lambda', 'defaultHttpTimeoutMs']);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) errors.push(`Unknown field "${key}".`);
  }

  const out: PartialConfig = {};

  if (raw.loadLevels !== undefined) {
    const v = raw.loadLevels;
    if (!Array.isArray(v) || v.length === 0 || !v.every(isPositiveNumber)) {
      errors.push('"loadLevels" must be a non-empty array of positive numbers.');
    } else {
      out.loadLevels = v;
    }
  }

  if (raw.defaultLoad !== undefined) {
    if (!isPositiveNumber(raw.defaultLoad)) errors.push('"defaultLoad" must be a positive number.');
    else out.defaultLoad = raw.defaultLoad;
  }

  if (raw.downstream !== undefined) {
    const d = raw.downstream;
    if (!isPlainObject(d)) {
      errors.push('"downstream" must be an object.');
    } else {
      out.downstream = {};
      for (const key of Object.keys(d)) {
        if (key !== 'rateLimitRps' && key !== 'p99LatencyMs') errors.push(`Unknown field "downstream.${key}".`);
      }
      for (const key of ['rateLimitRps', 'p99LatencyMs'] as const) {
        if (d[key] === undefined) continue;
        if (!isPositiveNumber(d[key])) errors.push(`"downstream.${key}" must be a positive number.`);
        else out.downstream[key] = d[key];
      }
    }
  }

  if (raw.lambda !== undefined) {
    const l = raw.lambda;
    if (!isPlainObject(l)) {
      errors.push('"lambda" must be an object.');
    } else {
      out.lambda = {};
      for (const key of Object.keys(l)) {
        if (key !== 'timeoutMs') errors.push(`Unknown field "lambda.${key}".`);
      }
      if (l.timeoutMs !== undefined) {
        if (!isPositiveNumber(l.timeoutMs)) errors.push('"lambda.timeoutMs" must be a positive number.');
        else out.lambda.timeoutMs = l.timeoutMs;
      }
    }
  }

  if (raw.defaultHttpTimeoutMs !== undefined) {
    if (!isPositiveNumber(raw.defaultHttpTimeoutMs)) errors.push('"defaultHttpTimeoutMs" must be a positive number.');
    else out.defaultHttpTimeoutMs = raw.defaultHttpTimeoutMs;
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: out };
}

/** Parses and validates the text of scalelens.config.json. */
export function parseConfigText(text: string): ValidationResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  return validateConfig(raw);
}

/**
 * Applies layers left to right over the defaults (later layers win).
 * Load levels are de-duplicated and sorted ascending.
 */
export function mergeConfig(...layers: PartialConfig[]): ScalelensConfig {
  const c: ScalelensConfig = {
    loadLevels: [...DEFAULT_CONFIG.loadLevels],
    defaultLoad: DEFAULT_CONFIG.defaultLoad,
    downstream: { ...DEFAULT_CONFIG.downstream },
    lambda: { ...DEFAULT_CONFIG.lambda },
    defaultHttpTimeoutMs: DEFAULT_CONFIG.defaultHttpTimeoutMs,
  };
  for (const layer of layers) {
    if (layer.loadLevels) c.loadLevels = [...new Set(layer.loadLevels)].sort((a, b) => a - b);
    if (layer.defaultLoad !== undefined) c.defaultLoad = layer.defaultLoad;
    if (layer.downstream?.rateLimitRps !== undefined) c.downstream.rateLimitRps = layer.downstream.rateLimitRps;
    if (layer.downstream?.p99LatencyMs !== undefined) c.downstream.p99LatencyMs = layer.downstream.p99LatencyMs;
    if (layer.lambda?.timeoutMs !== undefined) c.lambda.timeoutMs = layer.lambda.timeoutMs;
    if (layer.defaultHttpTimeoutMs !== undefined) c.defaultHttpTimeoutMs = layer.defaultHttpTimeoutMs;
  }
  return c;
}
