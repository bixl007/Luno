// Builds Luno's own API routes for `next start` in a throwaway copy of one commit. Three things differ from the site, and
// only in the copy: sign-in is a stand-in, the Groq address is MODEL_URL, and the pages (which need sign-in) are left out.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const root = here("../../..");
const GROQ = '"https://api.groq.com/openai/v1/chat/completions"';

export function buildLuno(ref: string): { folder: string; commit: string } {
  const commit = execFileSync("git", ["rev-parse", `${ref}^{commit}`], { cwd: root, encoding: "utf8" }).trim();
  const folder = here(`../.luno/${commit}`);
  if (existsSync(folder)) return { folder, commit };

  const making = `${folder}.making`;
  rmSync(making, { recursive: true, force: true });
  mkdirSync(making, { recursive: true });
  const files = ["src/app/api", "src/lib", "prisma", "package.json", "tsconfig.json"];
  execFileSync("tar", ["-x", "-C", making], { input: execFileSync("git", ["archive", commit, ...files], { cwd: root, maxBuffer: 1e9 }) });
  symlinkSync(`${root}/node_modules`, `${making}/node_modules`);

  rmSync(`${making}/src/app/api/webhooks`, { recursive: true });
  const groq = `${making}/src/lib/ai/compat.ts`;
  const parts = readFileSync(groq, "utf8").split(GROQ);
  if (parts.length !== 2) throw new Error("The Groq address is not where it was");
  writeFileSync(groq, parts.join("process.env.MODEL_URL!"));
  const tsconfig = JSON.parse(readFileSync(`${making}/tsconfig.json`, "utf8"));
  tsconfig.compilerOptions.paths["@clerk/nextjs/server"] = ["./src/signIn.ts"];
  writeFileSync(`${making}/tsconfig.json`, JSON.stringify(tsconfig));
  cpSync(here("signIn.ts"), `${making}/src/signIn.ts`);
  writeFileSync(`${making}/src/app/layout.tsx`, "export default ({ children }: any) => <html><body>{children}</body></html>;\n");
  writeFileSync(`${making}/src/app/page.tsx`, "export default () => <p>Ready</p>;\n");
  writeFileSync(`${making}/next.config.ts`, `export default { typescript: { ignoreBuildErrors: true }, eslint: { ignoreDuringBuilds: true }, outputFileTracingRoot: ${JSON.stringify(root)} };\n`);

  const env = { ...process.env, NODE_ENV: "production" as const, NEXT_TELEMETRY_DISABLED: "1", CHECKPOINT_DISABLE: "1" };
  const run = (bin: string, ...args: string[]) => execFileSync(process.execPath, [`${root}/node_modules/${bin}`, ...args], { cwd: making, env, stdio: "pipe" });
  run("prisma/build/index.js", "generate");
  run("next/dist/bin/next", "build");
  // The page's own code that follows a reply, for a program instead of a browser.
  execFileSync(`${root}/node_modules/.bin/esbuild`, ["src/lib/http/runFollower.ts", "--bundle", "--format=esm", "--outfile=client.mjs"], { cwd: making, stdio: "pipe" });
  renameSync(making, folder);
  return { folder, commit };
}

export const migrateLuno = (folder: string, databaseUrl: string) =>
  void execFileSync(process.execPath, [`${root}/node_modules/prisma/build/index.js`, "migrate", "deploy"], {
    cwd: folder,
    env: { ...process.env, DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: "1" },
    stdio: "pipe",
  });
