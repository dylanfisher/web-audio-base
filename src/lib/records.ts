/** @role The one way to build a total record from a registry of ids. */

/**
 * One value per id in `ids`, in the order the array gives them, keyed by the id itself. The array
 * is the registry, so the result is total by construction, which no type can prove about a
 * runtime array.
 *
 * `Object.fromEntries` is typed `{ [k: string]: T }` whatever it is handed, so the key type is
 * lost at the call. This is the one place that puts it back, so no caller has to waive
 * `no-unsafe-type-assertion` to describe a map it just built totally.
 */
export function fromIds<const Id extends PropertyKey, T>(
  ids: readonly Id[],
  value: (id: Id) => T,
): Record<Id, T> {
  // oxlint-disable-next-line no-unsafe-type-assertion
  return Object.fromEntries(ids.map((id) => [id, value(id)])) as Record<Id, T>;
}
