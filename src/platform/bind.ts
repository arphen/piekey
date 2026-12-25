// A room's hook keeps one object with everything behind the screen (its core); what the room does is plain
// functions over it. This hands them to the screen: the same functions for as long as the room is open.

type Bound<Core, T> = { [K in keyof T]: T[K] extends (core: Core, ...args: infer A) => infer R ? (...args: A) => R : never };

export function bindTo<Core, T extends Record<string, (core: Core, ...args: never[]) => unknown>>(core: Core, actions: T): Bound<Core, T> {
  return Object.fromEntries(Object.entries(actions).map(([name, action]) => [name, (...args: never[]) => action(core, ...args)])) as Bound<Core, T>;
}
