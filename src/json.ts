export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The value of an object's member `name`, or undefined unless that is the object's only member. */
export const onlyMember = (value: unknown, name: string): unknown =>
  isObject(value) && Object.keys(value).length === 1 && Object.hasOwn(value, name) ? value[name] : undefined;
