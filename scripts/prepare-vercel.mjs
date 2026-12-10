import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

const outputDirectory = ".vercel-build";

await rm(outputDirectory, { recursive: true, force: true });
await cp("public", outputDirectory, { recursive: true });
await mkdir(join(outputDirectory, "client"), { recursive: true });
await mkdir(join(outputDirectory, "shared"), { recursive: true });
await cp("dist/client", join(outputDirectory, "client"), { recursive: true });
await cp("dist/shared", join(outputDirectory, "shared"), { recursive: true });
