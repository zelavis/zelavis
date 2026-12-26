/**
 * `value` without any of `characters` at its end. It scans, because `/\/+$/` takes quadratic time on a long run of `/`,
 * and paths come from requests.
 */
export function trimTrailing(value: string, characters: string): string {
  let end = value.length;
  while (end > 0 && characters.includes(value[end - 1]!)) end -= 1;
  return value.slice(0, end);
}
