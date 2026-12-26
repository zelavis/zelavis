import { access } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/** The Platform a qualification runs against: the installed one, whichever release it is. */
export const installedPlatform = process.env.ZELAVIS_QUALIFICATION_PLATFORM ?? "/opt/zelavis/current/platform";

/** Imports an adapter of the installed release. Releases before the grouped layout keep it directly under `adapters`. */
export async function installedAdapter(directory, module) {
  const grouped = `${installedPlatform}/dist/adapters/${directory}/${module}`;
  const path = await access(grouped).then(() => grouped, (error) => {
    if (error.code !== "ENOENT") throw error;
    return `${installedPlatform}/dist/adapters/${module}`;
  });
  return import(pathToFileURL(path).href);
}
