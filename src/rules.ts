import { onlyMember } from "./json.ts";

/** One condition on an attribute. */
export type Rule = {
  readonly kind: "is one of" | "contains";
  readonly attribute: string;
  readonly values: ReadonlySet<string>;
};

// No dot, since JSON Logic's `var` reads one as a path into the context.
const ATTRIBUTE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

function attributeOf(node: unknown): string | undefined {
  const name = onlyMember(node, "var");
  return typeof name === "string" && ATTRIBUTE.test(name) ? name : undefined;
}

const pairIn = (value: unknown): [unknown, unknown] | undefined =>
  Array.isArray(value) && value.length === 2 ? [value[0], value[1]] : undefined;

// The V of `{"===": [{"var": ""}, V]}`.
function comparedValue(node: unknown): unknown {
  const pair = pairIn(onlyMember(node, "==="));
  return pair && onlyMember(pair[0], "var") === "" ? pair[1] : undefined;
}

function ruleOf(kind: Rule["kind"], attribute: string | undefined, values: unknown): Rule | undefined {
  if (attribute === undefined || !Array.isArray(values) || values.length === 0) return;
  if (!values.every((value) => typeof value === "string" && value !== "")) return;
  return { kind, attribute, values: new Set(values) };
}

/**
 * Reads the two shapes a condition may have, or returns undefined for any other JSON Logic:
 * - `{"in": [{"var": ATTRIBUTE}, [V1, V2, ...]]}`
 * - `{"some": [{"merge": [{"var": ATTRIBUTE}]}, {"or": [{"===": [{"var": ""}, V1]}, ...]}]}`
 */
export function parseRule(condition: unknown): Rule | undefined {
  const isOneOf = pairIn(onlyMember(condition, "in"));
  if (isOneOf) return ruleOf("is one of", attributeOf(isOneOf[0]), isOneOf[1]);
  const contains = pairIn(onlyMember(condition, "some"));
  if (!contains) return;
  const merged = onlyMember(contains[0], "merge");
  const comparisons = onlyMember(contains[1], "or");
  if (!Array.isArray(merged) || merged.length !== 1 || !Array.isArray(comparisons)) return;
  return ruleOf("contains", attributeOf(merged[0]), comparisons.map(comparedValue));
}

export function matches(rule: Rule, context: Readonly<Record<string, unknown>>): boolean {
  if (!Object.hasOwn(context, rule.attribute)) return false;
  const attribute = context[rule.attribute];
  if (typeof attribute === "string") return rule.values.has(attribute);
  return (
    rule.kind === "contains" &&
    Array.isArray(attribute) &&
    attribute.some((entry) => typeof entry === "string" && rule.values.has(entry))
  );
}

const sameRule = (a: Rule, b: Rule | undefined) =>
  a.kind === b?.kind &&
  a.attribute === b.attribute &&
  a.values.size === b.values.size &&
  [...a.values].every((value) => b.values.has(value));

/** Whether two flags have the same rules in the same order. */
export const sameRules = (a: readonly Rule[] = [], b: readonly Rule[] = []) =>
  a.length === b.length && a.every((rule, i) => sameRule(rule, b[i]));
