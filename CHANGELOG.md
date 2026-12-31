# Changelog

Release notes for every version are on [GitHub Releases](https://github.com/satee-dev/satee-openfeature-provider-node/releases).

## Unreleased

- Targeting rules. A flag can be on for everyone whose attribute "is one of" or "contains" certain values, before its
  percentage rollout applies to everyone else. Pass the attributes in the evaluation context, such as
  `{ targetingKey: String(user.id), plan: "pro", groups: ["beta"] }`. Values are compared as exact strings, so pass a
  numeric ID or attribute as a string; an attribute of another type matches nothing and is never an error. A match
  returns `true` with reason `TARGETING_MATCH`, with or without a targeting key. When no rule matches and the flag has
  no rollout, it returns `false` with reason `DEFAULT` and no error code.
- The provider reads the `/v3/` flag file, the format that carries rules, instead of `/v2/`. 0.5.0 and 0.5.1 keep
  reading `/v2/` and keep working, but see no rules: a targeted flag is rolled out to the same share for them, or off
  for every user when it has no rollout. Releases up to 0.4.0 keep reading `/v1/`, where a targeted flag is off for
  every user.
- A file is still rejected for any `targeting` other than a rollout or rules in the forms Satee writes.
- `ConfigurationChanged` also names a flag `ENABLED` in both files whose rules changed, or that gained or lost them.
- Passes conformance suite v0.8.0.

## 0.5.1 - 2026-12-04

- The npm package page links the [Node guide](https://satee.dev/docs/node/) as its homepage. No change to the provider.

## 0.5.0 - 2026-12-02

- Percentage rollouts. A flag rolled out to N% is on for close to N% of targeting keys, picked by a hash of the flag key
  and the targeting key: the same keys every time and in every Satee provider, independently per flag, and raising the
  share keeps every key that was on. Pass the user's ID as a string in `targetingKey`, such as
  `{ targetingKey: String(user.id) }`; a numeric ID counts as missing. Without a targeting key, or with an empty or
  non-string one, a rolled-out flag returns `false` with reason `DEFAULT` and no error code, so the SDK does not swap
  in the caller's default. A keyed evaluation returns reason `TARGETING_MATCH`.
- The provider reads the `/v2/` flag file, the format that carries rollouts, instead of `/v1/`. Releases up to 0.4.0
  keep reading `/v1/` and keep working, but see a rolled-out flag as off for every user.
- A file is still rejected for any `targeting` other than a rollout in the form Satee writes.
- `ConfigurationChanged` also names a flag `ENABLED` in both files whose rollout share changed, or that started or
  ended a rollout.
- Passes conformance suite v0.6.0.
