import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { bundlePlugin } from "@weivel/typescript/bundle";
import type { BoundDefinition } from "@weivel/typescript/host";
import { startHost, type RunningHost } from "@weivel/typescript/program";
import { describedLibrary, scratchHome, setVariables, type DescribedLibrary, type PlacedLibrary } from "@weivel/typescript/testing";

export const REPOSITORY = resolve(import.meta.dirname, "..", "..");
export const HOST_ID = "test-host";
export const LANGUAGE = "typescript";

const NATIVE = join(REPOSITORY, "native");

/** The stub's manifest as `plugin.json` holds it. */
export type Manifest = { readonly id: string; readonly version: string; readonly entry: string } & Record<string, unknown>;

export interface Home {
  readonly base: string;
  readonly runtime: string;
  /**
   * Writes `settings` into an install's settings file over what it holds, as a user editing the file by hand would,
   * so a value reaches the plugin that config's set refuses for its declared type.
   */
  editSettingsByHand(id: string, settings: Record<string, unknown>): void;
  /** Puts the process's places back as they were and deletes the home. */
  remove(): void;
}

interface LaidOutHome {
  readonly variables: readonly { readonly name: string; readonly value: string }[];
  readonly installs: readonly { readonly id: string; readonly settings_file: string }[];
}

function editedByHand(settingsFile: string, settings: Record<string, unknown>): void {
  const held = existsSync(settingsFile) ? (JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>) : {};
  mkdirSync(dirname(settingsFile), { recursive: true });
  writeFileSync(settingsFile, JSON.stringify({ ...held, ...settings }));
}

let runtimeTesting: DescribedLibrary | undefined;

/** runtime-testing's service, the test-only C library that lays a home out through runtime's own writers, loaded once. */
function testingService(): BoundDefinition {
  runtimeTesting ??= describedLibrary(join(NATIVE, "runtime_testing"));
  return runtimeTesting.described.get("runtime.testing")!;
}

function hintedLibrary(id: string, placed: PlacedLibrary): Record<string, unknown> {
  return { id, version: null, directory: placed.directory, binary: placed.binary };
}

function layOutHome(base: string, runtime: PlacedLibrary, bundle: string, settings: Record<string, unknown>): Promise<LaidOutHome> {
  const argument = {
    base,
    host_id: HOST_ID,
    installs: [{ manifest: stubManifest(), entry_source: bundle, settings }],
    libraries: [hintedLibrary("runtime", runtime)],
    holder: process.pid,
    layers: [{ language: LANGUAGE, runtime: "javascript" }],
  };
  return testingService().lay_out_home!({ argument }) as Promise<LaidOutHome>;
}

/**
 * Lays out a fresh home under the temporary directory through runtime-testing, as an install leaves one: the
 * registered loader `test-host`, the typescript-host's hint naming runtime, the stub installed and enabled with
 * `settings` over its defaults, and this process recorded as the loader's holder, so a SERVE run keeps running. The
 * process's places point into it until `remove`.
 */
export async function homeWith(bundle: string, settings: Record<string, unknown> = {}): Promise<Home> {
  const scratch = scratchHome({
    prefix: "stub-home-",
    libraries: { runtime: join(NATIVE, "runtime") },
    environment: () => ({}),
    files: () => [],
  });
  try {
    const base = join(scratch.base, "home");
    mkdirSync(base);
    const laidOut = await layOutHome(base, scratch.libraries.runtime!, bundle, settings);
    const restore = setVariables(Object.fromEntries(laidOut.variables.map((variable) => [variable.name, variable.value])));
    const remove = (): void => {
      restore();
      scratch.remove();
    };
    const settingsFiles = new Map(laidOut.installs.map((install) => [install.id, install.settings_file]));
    const editSettingsByHand = (id: string, settings: Record<string, unknown>): void => editedByHand(settingsFiles.get(id)!, settings);
    return { base, runtime: scratch.libraries.runtime!.binary, editSettingsByHand, remove };
  } catch (error) {
    scratch.remove();
    throw error;
  }
}

export function stubManifest(): Manifest {
  return JSON.parse(readFileSync(join(REPOSITORY, "plugin.json"), "utf8"));
}

/** Bundles the stub's entry into one module, as a plugin's build does, under `directory`. */
export function bundled(directory: string): Promise<string> {
  return bundlePlugin(join(REPOSITORY, "src", "plugin.ts"), directory);
}

/** Starts the host program over `home` with these arguments after the loader id, its log kept quiet. */
export function hostIn(home: Home, actionArguments: readonly string[] = []): Promise<RunningHost> {
  const quiet = (): void => undefined;
  return startHost({ hostLibraryPath: home.runtime, arguments: [LANGUAGE, HOST_ID, ...actionArguments], log: { debug: quiet, info: quiet, warn: quiet, error: quiet } });
}

/** Every line the log files in `home` hold, readable once the run stopped and its writer wrote them. */
export function loggedIn(home: Home): string {
  const files = readdirSync(home.base, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".log"));
  return files.map((file) => readFileSync(join(home.base, file), "utf8")).join("\n");
}

let realEnvironment: readonly { readonly name: string; readonly value: string }[] | undefined;

/** The environment as it stood at the first snapshot, before any home moved the places it names. */
function environmentBeforeAnyHome(): readonly { readonly name: string; readonly value: string }[] {
  realEnvironment ??= Object.entries(process.env).flatMap(([name, value]) => (value === undefined ? [] : [{ name, value }]));
  return realEnvironment;
}

/** What runtime-testing's places_snapshot answers: every file and folder in the places, a folder with a null sha256. */
export interface PlacesSnapshot {
  readonly entries: readonly { readonly path: string; readonly sha256: string | null; readonly size: number | bigint }[];
}

/** runtime-testing's snapshot of the places runtime resolves for this user with no override, the secrets file among them. */
export function realPlacesSnapshot(): Promise<PlacesSnapshot> {
  return testingService().places_snapshot!({ argument: { environment: environmentBeforeAnyHome() } }) as Promise<PlacesSnapshot>;
}
