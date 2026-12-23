import { rm } from "node:fs/promises";

await rm(new URL("../dist", import.meta.url), {
  recursive: true,
  force: true,
});

await rm(new URL("../.zelavis/build/capacity", import.meta.url), {
  recursive: true,
  force: true,
});
