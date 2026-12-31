import { FlagdCore } from "@openfeature/flagd-core";
import type { Logger } from "@openfeature/server-sdk";
import { isObject, onlyMember } from "./json.ts";
import { bucketingPrefix } from "./rollout.ts";
import { parseRule, type Rule, sameRules } from "./rules.ts";

/** A flag on for the targeting keys whose bucket is below `share`; `prefix` is the flag's `bucketingPrefix`. */
export type Rollout = { readonly share: number; readonly prefix: Uint8Array };

export type Flag = {
  state: "ENABLED" | "DISABLED";
  variants: { on: true; off: false };
  defaultVariant: "on" | "off";
  metadata?: unknown;
  /** Present on a targeted flag, which is on for everyone a rule matches. */
  rules?: readonly Rule[];
  /** The share for callers no rule matches, which is every caller on a flag without rules. */
  rollout?: Rollout;
};

export type FlagSet = {
  readonly revision: number;
  readonly flags: Readonly<Record<string, Flag>>;
  readonly evaluator: FlagdCore;
};

export class FlagFileError extends Error {
  override name = "FlagFileError";
}

export type Sha256Hex = (text: string) => Promise<string>;

// The URL carries a hash rather than the key, so the key stays out of access logs and bucket listings.
export async function flagFilePath(secret: string, sha256Hex: Sha256Hex): Promise<string> {
  const hash = await sha256Hex(`satee-flags-v1:${secret}`);
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new FlagFileError("hash is not SHA-256 hex");
  const pathId = hash.slice(0, 32);
  return `/v3/${pathId}/flags.json`;
}

export async function readBody(response: Response): Promise<string> {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer());
}

// flagd-core merges file and flag metadata with Object.assign, where an own "__proto__" key (which JSON.parse
// creates) would set the merged object's prototype.
const withoutProtoKey = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== "__proto__"));

// Compares values as JSON.parse produces them, so key order does not matter.
function jsonEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => jsonEqual(v, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return Object.is(a, b);
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && jsonEqual(a[k], b[k]));
}

// JSON.parse keeps the last of two members with the same name, where other parsers keep the first or refuse the
// file, so providers in other languages would serve different flags from it. Expects text JSON.parse accepted.
function repeatsAName(json: string): boolean {
  const names: (Set<string> | undefined)[] = [];
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === "{") names.push(new Set());
    else if (c === "[") names.push(undefined);
    else if (c === "}" || c === "]") names.pop();
    else if (c === '"') {
      let end = i + 1;
      while (end < json.length && json[end] !== '"') end += json[end] === "\\" ? 2 : 1;
      let next = end + 1;
      while (/[ \t\n\r]/.test(json.charAt(next))) next++;
      if (json[next] === ":") {
        const seen = names.at(-1);
        const name: string = JSON.parse(json.slice(i, end + 1));
        if (seen?.has(name)) return true;
        seen?.add(name);
      }
      i = end;
    }
  }
  return false;
}

const hasTargeting = (flag: unknown): flag is Record<string, unknown> =>
  isObject(flag) && Object.hasOwn(flag, "targeting");

const isWeight = (bucket: unknown, variant: string): bucket is [string, number] =>
  Array.isArray(bucket) &&
  bucket.length === 2 &&
  bucket[0] === variant &&
  Number.isInteger(bucket[1]) &&
  bucket[1] >= 0 &&
  bucket[1] <= 100;

// The share of a rollout, written one way so that every provider reads it alike, or undefined for anything else.
function shareOf(rollout: unknown): number | undefined {
  const buckets = onlyMember(rollout, "fractional");
  if (!Array.isArray(buckets) || buckets.length !== 2) return;
  const [on, off] = buckets;
  if (!isWeight(on, "on") || !isWeight(off, "off") || on[1] + off[1] !== 100) return;
  return on[1];
}

type Targeting = { share?: number; rules?: Rule[] };

// Reads the two forms of targeting a Satee flag may carry, a rollout or
// `{"if": [condition, "on", ..., rollout or null]}`, or returns undefined for any other targeting.
function parseTargeting(targeting: unknown): Targeting | undefined {
  const share = shareOf(targeting);
  if (share !== undefined) return { share };
  const branches = onlyMember(targeting, "if");
  if (!Array.isArray(branches) || branches.length < 3 || branches.length % 2 === 0) return;
  const rules: Rule[] = [];
  for (let i = 0; i < branches.length - 1; i += 2) {
    const rule = parseRule(branches[i]);
    if (rule === undefined || branches[i + 1] !== "on") return;
    rules.push(rule);
  }
  const last = branches.at(-1);
  if (last === null) return { rules };
  const shareOfOthers = shareOf(last);
  return shareOfOthers === undefined ? undefined : { rules, share: shareOfOthers };
}

const isFlag = (flag: unknown): flag is Flag =>
  isObject(flag) &&
  (flag.state === "ENABLED" || flag.state === "DISABLED") &&
  (flag.defaultVariant === "on" || flag.defaultVariant === "off") &&
  jsonEqual(flag.variants, { on: true, off: false });

const FLAG_FIELDS = ["state", "variants", "defaultVariant", "metadata"];

export function parseFlagFile(body: string, heldRevision: number | undefined, logger: Logger): FlagSet {
  let file: unknown;
  try {
    file = JSON.parse(body);
  } catch {
    throw new FlagFileError("file is not valid JSON");
  }
  if (repeatsAName(body)) throw new FlagFileError("file repeats a member name in one object");
  if (!isObject(file) || !isObject(file.flags) || "$evaluators" in file) {
    throw new FlagFileError("file is not a Satee flag file");
  }
  const targetings = new Map<string, Targeting>();
  for (const [key, flag] of Object.entries(file.flags)) {
    if (!hasTargeting(flag)) continue;
    const targeting = parseTargeting(flag.targeting);
    if (targeting === undefined || flag.defaultVariant !== "off") {
      throw new FlagFileError(`flag "${key}" carries targeting in a form Satee does not write`);
    }
    targetings.set(key, targeting);
  }
  // Targeting is JSON Logic that flagd-core runs on the event loop, where a few hundred bytes can
  // block it for minutes. flagd-core reads keys this check cannot see (inherited through a flag's
  // "__proto__"), so it gets a body holding only the fields copied here, and rules and rollouts are
  // evaluated from the parsed targeting alone.
  const flagsOnly = Object.fromEntries(
    Object.entries(file.flags).map(([key, flag]) => [
      key,
      isObject(flag)
        ? Object.fromEntries(
            FLAG_FIELDS.filter((f) => Object.hasOwn(flag, f)).map((f) => [
              f,
              f === "metadata" && isObject(flag[f]) ? withoutProtoKey(flag[f]) : flag[f],
            ]),
          )
        : flag,
    ]),
  );
  const invalid = Object.keys(flagsOnly).find((key) => !isFlag(flagsOnly[key]));
  if (invalid !== undefined) throw new FlagFileError(`flag "${invalid}" is not a Satee flag`);
  const metadata = isObject(file.metadata) ? withoutProtoKey(file.metadata) : undefined;
  const revision = metadata?.revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new FlagFileError("metadata.revision is not an integer from 0 to 2^53 - 1");
  }
  if (heldRevision !== undefined && revision < heldRevision) {
    throw new FlagFileError(`revision ${revision} is older than the held revision ${heldRevision}`);
  }
  const evaluator = new FlagdCore(undefined, {
    debug: () => {},
    info: () => {},
    warn: (...args) => logger.warn("Satee: flagd:", ...args),
    error: (...args) => logger.error("Satee: flagd:", ...args),
  });
  try {
    evaluator.setConfigurations(JSON.stringify({ flags: flagsOnly, metadata }));
  } catch {
    throw new FlagFileError("file is not a valid flagd configuration");
  }
  const flags = Object.fromEntries(
    Object.entries(flagsOnly as Record<string, Flag>).map(([key, flag]) => {
      const { rules, share } = targetings.get(key) ?? {};
      return [
        key,
        {
          ...flag,
          ...(rules && { rules }),
          ...(share !== undefined && { rollout: { share, prefix: bucketingPrefix(key) } }),
        },
      ];
    }),
  );
  return { revision, flags, evaluator };
}

export function changedKeys(before: FlagSet["flags"], after: FlagSet["flags"]): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => {
    const was = Object.hasOwn(before, key) ? before[key] : undefined;
    const now = Object.hasOwn(after, key) ? after[key] : undefined;
    if (was === undefined || now === undefined) return true;
    if (was.state !== now.state) return true;
    return (
      now.state === "ENABLED" &&
      (was.defaultVariant !== now.defaultVariant ||
        was.rollout?.share !== now.rollout?.share ||
        !sameRules(was.rules, now.rules))
    );
  });
}
