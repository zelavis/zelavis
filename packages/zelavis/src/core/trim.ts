/**
 * Trimming by scanning, for values that come from requests, hostnames and URLs.
 *
 * `/\/+$/` tries every start in a long run of `/` that is not at the end, so its time grows with the square of the
 * length: a 15 KB request path held the whole process for a third of a second.
 */

/** `value` without any of `characters` at its end. */
export function trimTrailing(value: string, characters: string): string {
  let end = value.length;
  while (end > 0 && characters.includes(value[end - 1]!)) end -= 1;
  return value.slice(0, end);
}

/** `value` without any of `characters` at its start and end. */
export function trimEnds(value: string, characters: string): string {
  let start = 0;
  while (start < value.length && characters.includes(value[start]!)) start += 1;
  return trimTrailing(value.slice(start), characters);
}
