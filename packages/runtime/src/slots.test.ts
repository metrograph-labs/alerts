import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeHostPorts } from "@mark1russell7/service/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FOLD_VERSION } from "./start-snapshot.ts";
import {
  adoptLive,
  checkoutOf,
  entryRoot,
  FOLD_FILE,
  foldChange,
  copyReadsOf,
  DEPLOY_MARK_FILE,
  DEPLOY_MARK_SPAN,
  DEPLOY_MARK_TAIL,
  deployMarkEnd,
  deployMarkText,
  foldHeapLimit,
  FOLD_HEAP_FLOOR,
  hostReserveOf,
  foldHeapOf,
  heapFlags,
  heapOf,
  FOLD_HEAP_RESERVE,
  exactUpgrade,
  keyChange,
  keyFolds,
  sourceChanges,
  KEY_PARTS_NAMED,
  partChanges,
  keyStep,
  startKeysOf,
  foldStep,
  memInfoOf,
  parseDeployArgs,
  parseFilesArgs,
  parseHeldArgs,
  privatePath,
  filesOutcome,
  STAGE_MEMORY_FLOOR,
  stepsAfterStage,
  takesDown,
  stopBeforeStage,
  stopRefusal,
  foldVersionOf,
  foreignLinks,
  insideFolder,
  installArgs,
  liveRoot,
  loadStep,
  otherSlot,
  parseDeployFile,
  parseSwapTarget,
  pnpmCall,
  readLive,
  readPackageLinks,
  runStep,
  samePath,
  SERVICE_PACKAGE,
  stageScope,
  slotOfTarget,
  slotsOf,
  slotsOfCheckout,
  STAGE_CHECKS,
  SUPERVISOR_FILES,
  supervisorChanges,
  swapLink,
  swapRefusal,
  withDeployLock,
  withMark,
  type CopyReadStatus,
  type LiveState,
  type StageMark,
} from "./slots.ts";

const SHA = "1".repeat(40);
const OTHER_SHA = "2".repeat(40);
const goodMark: StageMark = { sha: SHA, at: "2026-11-19T02:00:00.000Z", checks: [...STAGE_CHECKS] };
const linkTo = (slot: "a" | "b" | undefined): LiveState => ({ kind: "link", target: "live-x", slot });
const TO_B = { slot: "b", commit: SHA.slice(0, 7) } as const;

describe("the names and paths of the slots (AL-89)", () => {
  it("gives two slots next to the live path, and the other slot of each", () => {
    expect(slotsOf(join("top", "live"))).toEqual({ live: join("top", "live"), a: join("top", "live-a"), b: join("top", "live-b") });
    expect(otherSlot("a")).toBe("b");
    expect(otherSlot("b")).toBe("a");
  });

  it("gives the folder of the package from the path of an entry, and the fallback for another path", () => {
    const entry = join("top", "live", "packages", "runtime", "src", "main.ts");
    expect(entryRoot(entry, "fallback")).toBe(join("top", "live", "packages", "runtime"));
    expect(entryRoot(undefined, "fallback")).toBe("fallback");
    expect(entryRoot(join("top", "live", "packages", "runtime", "main.ts"), "fallback")).toBe("fallback");
    expect(entryRoot(join("top", "src", "notes.txt"), "fallback")).toBe("fallback");
    expect(checkoutOf(join("top", "live", "packages", "runtime"))).toBe(join("top", "live"));
  });

  it("takes the live path from ALERTS_LIVE in place of the path of the entry, for a first deploy", () => {
    const entry = join("top", "live-b", "packages", "runtime", "src", "deploy.ts");
    const live = join("top", "live");
    expect(liveRoot({ ALERTS_LIVE: live }, entry, "fallback")).toBe(join(live, "packages", "runtime"));
    expect(checkoutOf(liveRoot({ ALERTS_LIVE: live }, entry, "fallback"))).toBe(live);
    // With no variable, or an empty one, the entry gives the folder, as before.
    expect(liveRoot({}, entry, "fallback")).toBe(join("top", "live-b", "packages", "runtime"));
    expect(liveRoot({ ALERTS_LIVE: "" }, entry, "fallback")).toBe(join("top", "live-b", "packages", "runtime"));
    expect(liveRoot({ ALERTS_LIVE: live }, undefined, "fallback")).toBe(join(live, "packages", "runtime"));
  });

  it("compares paths with no case on Windows, and with the case elsewhere", () => {
    expect(samePath("C:\\Git\\Live-A\\", "\\\\?\\c:\\git\\live-a", "win32")).toBe(true);
    expect(samePath("/srv/Live-a", "/srv/live-a", "linux")).toBe(false);
    expect(samePath("/srv/live-a/", "/srv/live-a", "linux")).toBe(true);
  });

  it("finds the slot of a relative or a full target, and no slot for another folder", () => {
    const slots = slotsOf(join(tmpdir(), "live"));
    expect(slotOfTarget(slots, "live-b")).toBe("b");
    expect(slotOfTarget(slots, slots.a)).toBe("a");
    expect(slotOfTarget(slots, join(tmpdir(), "elsewhere"))).toBeUndefined();
  });

  // AL-227: the rules of the platform apply on a host of each system. Thus these cases give the same result on Windows
  // and on linux, and CI on linux examines the Windows cases.
  it("finds the slot of a target by the rules of the platform, on a host of each system", () => {
    const windows = { live: "D:\\git\\live", a: "D:\\git\\live-a", b: "D:\\git\\live-b" };
    expect(slotOfTarget(windows, "live-b", "win32")).toBe("b");
    expect(slotOfTarget(windows, "\\\\?\\D:\\git\\live-a", "win32")).toBe("a");
    expect(slotOfTarget(windows, "d:\\GIT\\Live-B\\", "win32")).toBe("b");
    expect(slotOfTarget(windows, "D:\\git\\other", "win32")).toBeUndefined();
    const linux = { live: "/x/live", a: "/x/live-a", b: "/x/live-b" };
    expect(slotOfTarget(linux, "live-b", "linux")).toBe("b");
    expect(slotOfTarget(linux, "/x/Live-b", "linux")).toBeUndefined();
  });
});

describe("the swap of the live link on the file system (AL-89)", () => {
  let top = "";
  beforeEach(async () => {
    top = await mkdtemp(join(tmpdir(), "alerts-slots-"));
  });
  afterEach(async () => {
    await rm(top, { recursive: true, force: true });
  });

  it("adopts a checkout as slot a, and swaps the link to slot b and back with each slot kept", async () => {
    const slots = slotsOf(join(top, "live"));
    await mkdir(slots.live);
    await writeFile(join(slots.live, "marker"), "a");
    expect(await readLive(slots)).toEqual({ kind: "folder" });

    await adoptLive(slots);
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
    expect(await readFile(join(slots.live, "marker"), "utf8")).toBe("a");

    await mkdir(slots.b);
    await writeFile(join(slots.b, "marker"), "b");
    await swapLink(slots.live, slots.b);
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
    expect(await readFile(join(slots.live, "marker"), "utf8")).toBe("b");
    expect(await readFile(join(slots.a, "marker"), "utf8")).toBe("a");

    await swapLink(slots.live, slots.a);
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
    // The swap leaves no temporary link.
    expect((await readdir(top)).sort()).toEqual(["live", "live-a", "live-b"]);
  });

  it("finds the live link of a checkout that is the real path of a slot (AL-169)", async () => {
    const slots = slotsOf(join(top, "live"));
    await mkdir(slots.a);
    await mkdir(slots.b);
    await swapLink(slots.live, slots.b);
    // A unit in the live folder runs in the real path of slot b.
    expect(await slotsOfCheckout(slots.b)).toEqual(slots);
    expect(await slotsOfCheckout(slots.live)).toEqual(slots);
    // Slot a is not the target of the link, thus it is a checkout of its own.
    expect(await slotsOfCheckout(slots.a)).toEqual(slotsOf(slots.a));
    // A folder with a name like a slot and no link next to it is a checkout of its own.
    const other = join(top, "repo-b");
    await mkdir(other);
    expect(await slotsOfCheckout(other)).toEqual(slotsOf(other));
  });

  it("starts each process through the link in the slot that the link names at its start", async () => {
    const slots = slotsOf(join(top, "live"));
    for (const name of ["a", "b"] as const) {
      await mkdir(slots[name]);
      await writeFile(join(slots[name], "marker"), name);
    }
    // The supervisor gives each start the live path as its folder, as `hostGroup` does with the root of `entryRoot`.
    const start = (): string => spawnSync(process.execPath, ["-e", "process.stdout.write(require('node:fs').readFileSync('marker', 'utf8'))"], { cwd: slots.live, encoding: "utf8" }).stdout;
    await swapLink(slots.live, slots.a);
    expect(start()).toBe("a");
    await swapLink(slots.live, slots.b);
    expect(start()).toBe("b");
  });

  it("refuses to swap a live path that is a folder, and to adopt a link or over an existing slot a", async () => {
    const slots = slotsOf(join(top, "live"));
    await mkdir(slots.live);
    await mkdir(slots.b);
    await expect(swapLink(slots.live, slots.b)).rejects.toThrow("not a link");
    await mkdir(slots.a);
    await expect(adoptLive(slots)).rejects.toThrow("Slot a exists");
    await rm(slots.live, { recursive: true });
    await swapLink(slots.live, slots.a);
    await expect(adoptLive(slots)).rejects.toThrow("a link already");
  });
});

describe("the marks of a stage and the swap rule (AL-89)", () => {
  it("reads no mark from no file, a bad text or a bad form, and keeps only the good marks", () => {
    expect(parseDeployFile(undefined)).toEqual({ format: 1, marks: {} });
    expect(parseDeployFile("{")).toEqual({ format: 1, marks: {} });
    expect(parseDeployFile(JSON.stringify({ format: 2, marks: { a: goodMark } }))).toEqual({ format: 1, marks: {} });
    const text = JSON.stringify({ format: 1, marks: { a: goodMark, b: { sha: SHA, at: "x", checks: "install" } } });
    expect(parseDeployFile(text)).toEqual({ format: 1, marks: { a: goodMark } });
  });

  it("keeps the commit time of a mark only when it is a whole number (AL-295)", () => {
    const timed = { ...goodMark, time: 1_764_000_000 };
    expect(parseDeployFile(JSON.stringify({ format: 1, marks: { a: timed } }))).toEqual({ format: 1, marks: { a: timed } });
    expect(parseDeployFile(JSON.stringify({ format: 1, marks: { a: { ...goodMark, time: "x" } } }))).toEqual({ format: 1, marks: { a: goodMark } });
    expect(parseDeployFile(JSON.stringify({ format: 1, marks: { a: { ...goodMark, time: 1.5 } } }))).toEqual({ format: 1, marks: { a: goodMark } });
  });

  it("sets and removes the mark of one slot", () => {
    const file = withMark({ format: 1, marks: {} }, "b", goodMark);
    expect(file.marks.b).toEqual(goodMark);
    expect(withMark(file, "b", undefined)).toEqual({ format: 1, marks: {} });
  });

  it("swaps only to a slot staged at its commit with each check and no change", () => {
    const facts = { target: TO_B, live: linkTo("a"), mark: goodMark, head: SHA, clean: true };
    expect(swapRefusal(facts)).toBeUndefined();
    expect(swapRefusal({ ...facts, live: { kind: "folder" } })).toContain("adopt");
    expect(swapRefusal({ ...facts, live: linkTo(undefined) })).toContain("adopt");
    expect(swapRefusal({ ...facts, head: undefined })).toContain("Slot b has no checkout");
    expect(swapRefusal({ ...facts, mark: undefined })).toContain("no stage");
    expect(swapRefusal({ ...facts, head: OTHER_SHA })).toContain("Slot b has the commit 2222222");
    expect(swapRefusal({ ...facts, head: OTHER_SHA, target: { slot: "b", commit: OTHER_SHA.slice(0, 7) } })).toContain("no stage");
    expect(swapRefusal({ ...facts, mark: { ...goodMark, checks: ["install", "config"] } })).toContain("load");
    // A stage of the code before AL-112 step 2 wrote no file of the outage bundles. Thus a swap refuses its mark.
    expect(swapRefusal({ ...facts, mark: { ...goodMark, checks: ["install", "config", "load"] } })).toContain("bundles");
    expect(swapRefusal({ ...facts, clean: false })).toContain("changes");
  });

  it("refuses a swap when a package link of either slot resolves outside its slot (AL-144)", () => {
    const facts = { target: TO_B, live: linkTo("a"), mark: goodMark, head: SHA, clean: true };
    const bad = [{ path: "/x/live-a/node_modules/pkg", target: "/x/live/node_modules/.pnpm/pkg" }];
    expect(swapRefusal({ ...facts, foreign: { live: [], target: [] } })).toBeUndefined();
    expect(swapRefusal({ ...facts, foreign: { live: [], target: bad } })).toContain("Slot b has 1 package links outside its folder");
    expect(swapRefusal({ ...facts, foreign: { live: bad, target: [] } })).toContain("relink a");
  });
});

describe("the swap as a compare and swap with the deploy lock (AL-167)", () => {
  it("reads the target of a swap only from a slot name and the start of a commit", () => {
    expect(parseSwapTarget(["a", "09f542f"])).toEqual({ slot: "a", commit: "09f542f" });
    expect(parseSwapTarget(["b", SHA])).toEqual({ slot: "b", commit: SHA });
    expect(parseSwapTarget([])).toBeUndefined();
    expect(parseSwapTarget(["a"])).toBeUndefined();
    expect(parseSwapTarget(["c", "09f542f"])).toBeUndefined();
    expect(parseSwapTarget(["a", "09f5"])).toBeUndefined();
    expect(parseSwapTarget(["a", "main"])).toBeUndefined();
    expect(parseSwapTarget(["a", "09f542f", "x"])).toBeUndefined();
  });

  it("refuses a target that the live link names already, and a target slot with another commit", () => {
    const facts = { target: TO_B, live: linkTo("a"), mark: goodMark, head: SHA, clean: true };
    expect(swapRefusal(facts)).toBeUndefined();
    // The crossed swaps of 2026-11-24: the link names slot b after a swap of another operator, and this swap wants slot b.
    expect(swapRefusal({ ...facts, live: linkTo("b") })).toContain("a link to slot b already");
    expect(swapRefusal({ ...facts, target: { slot: "b", commit: OTHER_SHA.slice(0, 7) } })).toContain(`not ${OTHER_SHA.slice(0, 7)}`);
  });

  describe("on the file system", () => {
    let top = "";
    beforeEach(async () => {
      top = await mkdtemp(join(tmpdir(), "alerts-swap-lock-"));
    });
    afterEach(async () => {
      await rm(top, { recursive: true, force: true });
    });

    /** This function is the swap of `deploy.ts` with no stage facts: the lock, the read of the link, the compare and the change. */
    const lockedSwap = (slots: ReturnType<typeof slotsOf>, lock: string, slot: "a" | "b"): Promise<void> =>
      withDeployLock(lock, nodeHostPorts(), async () => {
        const live = await readLive(slots);
        const refusal = swapRefusal({ target: { slot, commit: SHA.slice(0, 7) }, live, mark: goodMark, head: SHA, clean: true });
        if (refusal !== undefined) throw new Error(refusal);
        await swapLink(slots.live, slots[slot]);
      });

    it("lets one of two swaps at once change the link, and refuses the other", async () => {
      const slots = slotsOf(join(top, "live"));
      await mkdir(slots.a);
      await mkdir(slots.b);
      await swapLink(slots.live, slots.b);
      const lock = join(top, "host", "deploy.lock");
      const results = await Promise.allSettled([lockedSwap(slots, lock, "a"), lockedSwap(slots, lock, "a")]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const refused = results.find((result) => result.status === "rejected");
      expect(String(refused?.status === "rejected" ? refused.reason : "")).toMatch(/deploy lock|already/u);
      expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
      // The lock goes at the end of each swap. Thus the next deploy takes it.
      await expect(lockedSwap(slots, lock, "b")).resolves.toBeUndefined();
      expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
    });

    it("refuses the second of two crossed swaps, thus the link keeps the slot of the first", async () => {
      const slots = slotsOf(join(top, "live"));
      await mkdir(slots.a);
      await mkdir(slots.b);
      await swapLink(slots.live, slots.b);
      const lock = join(top, "host", "deploy.lock");
      // Two operators read slot b as live, and each wants slot a. The first swap goes. The second finds slot a live.
      await lockedSwap(slots, lock, "a");
      await expect(lockedSwap(slots, lock, "a")).rejects.toThrow("a link to slot a already");
      expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
    });

    it("does no work while another live process holds the lock", async () => {
      const lock = join(top, "host", "deploy.lock");
      let ran = 0;
      await withDeployLock(lock, nodeHostPorts(), async () => {
        await expect(withDeployLock(lock, nodeHostPorts(), async () => void ran++)).rejects.toThrow("holds the deploy lock");
      });
      expect(ran).toBe(0);
      await withDeployLock(lock, nodeHostPorts(), async () => void ran++);
      expect(ran).toBe(1);
    });
  });
});

describe("the package links of a slot (AL-144)", () => {
  it("tells a path in a folder from a path next to it, on each platform", () => {
    expect(insideFolder("/x/live-a", "/x/live-a/node_modules/pkg", "linux")).toBe(true);
    expect(insideFolder("/x/live-a", "/x/live-a", "linux")).toBe(true);
    // The live path is a prefix of the name of the slot, but not a folder of it.
    expect(insideFolder("/x/live", "/x/live-a/node_modules", "linux")).toBe(false);
    expect(insideFolder("/x/live-a", "/x/live/node_modules", "linux")).toBe(false);
    expect(insideFolder("D:\\git\\live-a", "\\\\?\\d:\\GIT\\live-a\\node_modules\\pkg", "win32")).toBe(true);
    expect(insideFolder("D:\\git\\live-a", "D:\\git\\live\\node_modules\\pkg", "win32")).toBe(false);
  });

  it("gives the links whose target is outside the slot, and starts a relative target at the folder of the link", () => {
    const links = [
      { path: "/x/live-a/node_modules/one", target: "/x/live-a/node_modules/.pnpm/one" },
      { path: "/x/live-a/node_modules/two", target: ".pnpm/two" },
      { path: "/x/live-a/node_modules/three", target: "/x/live/node_modules/.pnpm/three" },
      { path: "/x/live-a/packages/core/node_modules/four", target: "../../../../live-b/node_modules/.pnpm/four" },
    ];
    expect(foreignLinks("/x/live-a", links, "linux").map((link) => link.path)).toEqual([
      "/x/live-a/node_modules/three",
      "/x/live-a/packages/core/node_modules/four",
    ]);
  });

  it("gives the foreign links of a Windows slot by the rules of Windows, on a host of each system (AL-227)", () => {
    const links = [
      { path: "D:\\git\\live-a\\node_modules\\one", target: "\\\\?\\D:\\git\\live-a\\node_modules\\.pnpm\\one" },
      { path: "D:\\git\\live-a\\node_modules\\two", target: "D:\\git\\live\\node_modules\\.pnpm\\two" },
      { path: "D:\\git\\live-a\\node_modules\\three", target: ".pnpm\\three" },
    ];
    expect(foreignLinks("D:\\git\\live-a", links, "win32").map((link) => link.path)).toEqual(["D:\\git\\live-a\\node_modules\\two"]);
  });

  describe("on the file system", () => {
    let top = "";
    beforeEach(async () => {
      top = await mkdtemp(join(tmpdir(), "alerts-links-"));
    });
    afterEach(async () => {
      await rm(top, { recursive: true, force: true });
    });

    it("finds the links that an adopt leaves on the old path of the checkout", async () => {
      const slots = slotsOf(join(top, "live"));
      const store = join(slots.live, "node_modules", ".pnpm", "pkg");
      await mkdir(store, { recursive: true });
      await mkdir(join(slots.live, "node_modules", "@scope"), { recursive: true });
      await mkdir(join(slots.live, "packages", "core", "node_modules"), { recursive: true });
      // An install on Windows makes junctions with absolute targets, as these links.
      await symlink(store, join(slots.live, "node_modules", "pkg"), "junction");
      await symlink(store, join(slots.live, "node_modules", "@scope", "inner"), "junction");
      await symlink(store, join(slots.live, "packages", "core", "node_modules", "pkg"), "junction");
      expect(foreignLinks(slots.live, await readPackageLinks(slots.live))).toEqual([]);

      await adoptLive(slots);
      const links = await readPackageLinks(slots.a);
      expect(links).toHaveLength(3);
      // Each link still names the live path. After a swap to slot b, it names slot b.
      expect(foreignLinks(slots.a, links)).toHaveLength(3);
    });

    it("reads no link from a slot with no node_modules", async () => {
      await mkdir(join(top, "empty"));
      expect(await readPackageLinks(join(top, "empty"))).toEqual([]);
    });
  });
});

describe("the parts of the supervisor and the calls of pnpm (AL-89)", () => {
  const parts = Object.fromEntries([...SUPERVISOR_FILES.map((file) => [file, `hash of ${file}`]), [SERVICE_PACKAGE, "0.10.0"]]);

  it("gives each part of the supervisor that changes, and counts a missing part as a change", () => {
    expect(supervisorChanges(parts, { ...parts })).toEqual([]);
    expect(supervisorChanges(parts, { ...parts, "packages/runtime/src/host.ts": "new" })).toEqual(["packages/runtime/src/host.ts"]);
    expect(supervisorChanges(parts, { ...parts, [SERVICE_PACKAGE]: undefined })).toEqual([SERVICE_PACKAGE]);
  });

  it("starts a script of pnpm with Node, a program by its name, and refuses no program on Windows", () => {
    expect(pnpmCall({ PNPM: "/opt/pnpm/pnpm.cjs" }, "/usr/bin/node", "linux")).toEqual({ program: "/usr/bin/node", prefix: ["/opt/pnpm/pnpm.cjs"] });
    expect(pnpmCall({ PNPM: "/opt/pnpm/pnpm" }, "/usr/bin/node", "linux")).toEqual({ program: "/opt/pnpm/pnpm", prefix: [] });
    expect(pnpmCall({}, "/usr/bin/node", "linux")).toEqual({ program: "pnpm", prefix: [] });
    expect(pnpmCall({}, "node.exe", "win32")).toHaveProperty("refused");
  });

  it("installs with the lockfile: the runtime only, or each package for the local page", () => {
    expect(installArgs(false).slice(0, 2)).toEqual(["install", "--frozen-lockfile"]);
    expect(installArgs(false)).toEqual(expect.arrayContaining(["--prod", "--filter", "@mark1russell7/alerts-runtime..."]));
    expect(installArgs(true)).not.toContain("--prod");
  });

  it("caps a stage at a quarter of the memory of the host, with a floor, and a low weight for the processor", () => {
    expect(stageScope(1024 * 2 ** 20)).toEqual(["--user", "--scope", "--quiet", "-p", `MemoryHigh=${256 * 2 ** 20}`, "-p", "CPUWeight=10"]);
    expect(stageScope(100 * 2 ** 20)).toContain(`MemoryHigh=${64 * 2 ** 20}`);
  });

  it("caps a stage at the free memory less the reserve of the host, when the runtime is down", async () => {
    const total = 768 * 2 ** 20;
    const capOf = (available: number, reserve?: number): string | undefined => stageScope(total, { available, swap: 900 }, reserve).find((each) => each.startsWith("MemoryHigh="));
    // The small host of 2026-12-30: a quarter is 192 MiB, and the install stood at that limit for minutes. The swap is not in the limit.
    expect(capOf(588)).toBe(`MemoryHigh=${460 * 2 ** 20}`);
    expect(capOf(588, 200)).toBe(`MemoryHigh=${388 * 2 ** 20}`);
    // The limit is never below the limit next to a live runtime.
    expect(capOf(250)).toBe(`MemoryHigh=${192 * 2 ** 20}`);
    expect(capOf(588, 4096)).toBe(`MemoryHigh=${192 * 2 ** 20}`);
    // With a live runtime, the same host keeps the quarter.
    expect(stageScope(total)).toContain(`MemoryHigh=${192 * 2 ** 20}`);
    // The script runs at its import. Thus the gate reads its text: only the stop of the deploy lifts the limit.
    const script = await readFile(new URL("./deploy.ts", import.meta.url), "utf8");
    expect([...script.matchAll(/await stage\(([^;]*)\);/g)].map((match) => match[1]!.split(", ").at(-1)).sort()).toEqual(["false", "stopped"]);
  });
});

describe("the load step of a stage (AL-89)", () => {
  const saved = { home: process.env["ALERTS_HOME"], keep: process.env["ALERTS_STEP_KEEP"] };
  afterEach(() => {
    for (const [name, value] of [["ALERTS_HOME", saved.home], ["ALERTS_STEP_KEEP", saved.keep]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("loads the slot in the scratch home, and not in the live home of the process", () => {
    process.env["ALERTS_HOME"] = join(tmpdir(), "alerts-live-home");
    const runtime = join("slot-b", "packages", "runtime");
    const scratch = join(tmpdir(), "alerts-load-x");
    const step = loadStep(runtime, scratch, "/usr/bin/node");
    expect(step.program).toBe("/usr/bin/node");
    expect(step.args).toEqual([join(runtime, "src", "main.ts"), "load"]);
    expect(step.env).toEqual({ ALERTS_HOME: scratch });
    expect(Object.values(step.env)).not.toContain(process.env["ALERTS_HOME"]);
  });

  it("merges the env of a step over process.env: the scratch home wins, and the other variables of the process stay", async () => {
    const live = await mkdtemp(join(tmpdir(), "alerts-live-"));
    const scratch = await mkdtemp(join(tmpdir(), "alerts-load-"));
    process.env["ALERTS_HOME"] = live;
    process.env["ALERTS_STEP_KEEP"] = "kept";
    try {
      const step = loadStep(scratch, scratch, process.execPath);
      const print = "process.stdout.write(JSON.stringify([process.env.ALERTS_HOME, process.env.ALERTS_STEP_KEEP]))";
      const result = await runStep("load", step.program, ["-e", print], scratch, step.env);
      expect(JSON.parse(result.stdout)).toEqual([scratch, "kept"]);
    } finally {
      await rm(live, { recursive: true, force: true });
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it("throws with the name and the exit code of a failed step", async () => {
    await expect(runStep("load", process.execPath, ["-e", "process.exit(3)"], tmpdir())).rejects.toThrow('The step "load" failed with the code 3.');
  });
});

describe("the fold version of a slot (AL-153)", () => {
  it("reads FOLD_VERSION from the fold file of this checkout", async () => {
    const text = await readFile(new URL(`../../../${FOLD_FILE}`, import.meta.url), "utf8");
    expect(foldVersionOf(text)).toBe(FOLD_VERSION);
  });

  it("gives no version for no text or a text with no version line", () => {
    expect(foldVersionOf(undefined)).toBeUndefined();
    expect(foldVersionOf("export const OTHER = 3;\n")).toBeUndefined();
    expect(foldVersionOf("// export const FOLD_VERSION = 4;\n")).toBeUndefined();
  });

  it("tells a change of the version with the steps, and nothing for the same version", () => {
    expect(foldChange(2, 2)).toBeUndefined();
    expect(foldChange(undefined, undefined)).toBeUndefined();
    const line = foldChange(1, 2) ?? "";
    expect(line).toContain("from 1 to 2");
    expect(line).toContain("deploy.ts fold");
    expect(foldChange(undefined, 2)).toContain("from none to 2");
  });

  it("folds with the live slot on the live home, with the profile of the supervised runtime", () => {
    const runtime = join("slot-b", "packages", "runtime");
    const home = join(tmpdir(), "alerts-home");
    const step = foldStep(runtime, home, "/usr/bin/node", "good");
    expect(step.args).toEqual([join(runtime, "src", "main.ts"), "fold", "good"]);
    expect(step.env).toEqual({ ALERTS_HOME: home, SERVICE_PROFILE: "daemon" });
  });
});

describe("the heap limit of the fold (AL-175)", () => {
  const MEMINFO = ["MemTotal:        1048576 kB", "MemFree:           80000 kB", "MemAvailable:     616448 kB", "SwapTotal:       2097148 kB", "SwapFree:        1837804 kB", ""].join("\n");

  it("reads the available memory and the free swap of /proc/meminfo in MiB", () => {
    expect(memInfoOf(MEMINFO)).toEqual({ available: 602, swap: 1794, total: 1024 });
    expect(memInfoOf("MemAvailable:     616448 kB\n")).toEqual({ available: 602, swap: 0 });
    expect(memInfoOf("MemTotal:        1048576 kB\n")).toBeUndefined();
  });

  it("gives the free memory and swap less the reserve, when that is above the default limit", () => {
    const memory = { available: 602, swap: 1794 };
    expect(foldHeapLimit(memory, 530)).toBe(602 + 1794 - FOLD_HEAP_RESERVE);
  });

  it("uses at most as much swap as the memory of the host (AL-245)", () => {
    // The host of 2026-11-29: all the swap gave a heap of more than 2200 MiB, and the fold did not end in 20 min.
    expect(foldHeapLimit({ available: 602, swap: 1794, total: 1024 }, 530)).toBe(602 + 1024 - FOLD_HEAP_RESERVE);
    expect(foldHeapLimit({ available: 602, swap: 300, total: 1024 }, 530)).toBe(602 + 300 - FOLD_HEAP_RESERVE);
  });

  it("reads the heap of the variable of the deploy, and refuses a bad value (AL-245)", () => {
    expect(foldHeapOf(undefined)).toBeUndefined();
    expect(foldHeapOf(" ")).toBeUndefined();
    expect(foldHeapOf("1536")).toBe(1536);
    expect(() => foldHeapOf("1.5g")).toThrow("ALERTS_FOLD_HEAP");
    expect(() => foldHeapOf("10")).toThrow("64 or more");
    expect(heapOf("ALERTS_OTHER_HEAP", "512")).toBe(512);
    expect(() => heapOf("ALERTS_OTHER_HEAP", "x")).toThrow("ALERTS_OTHER_HEAP");
    expect(heapFlags(undefined)).toEqual([]);
    expect(heapFlags(448)).toEqual(["--max-old-space-size=448"]);
  });

  it("keeps the default limit of node when the host gives no more", () => {
    expect(foldHeapLimit({ available: 3000, swap: 0 }, 4144)).toBeUndefined();
    expect(foldHeapLimit({ available: 530 + FOLD_HEAP_RESERVE, swap: 0 }, 530)).toBeUndefined();
    expect(foldHeapLimit({ available: 531 + FOLD_HEAP_RESERVE, swap: 0 }, 530)).toBe(531);
  });

  it("leaves the reserve of the host, also below the default limit of node (AL-255)", () => {
    // The shared computer of 2026-11-30: 4 GB free, a reserve of 2 GB and a default limit of 4144 MiB.
    expect(foldHeapLimit({ available: 4096, swap: 0 }, 4144, 2048)).toBe(2048);
    expect(foldHeapLimit({ available: 8192, swap: 0 }, 4144, 2048)).toBe(6144);
    // A heap below the floor makes the collector work with no end, thus the floor goes first.
    expect(foldHeapLimit({ available: 2200, swap: 0 }, 4144, 2048)).toBe(FOLD_HEAP_FLOOR);
    // A reserve of 0 is a reserve too.
    expect(foldHeapLimit({ available: 3000, swap: 0 }, 4144, 0)).toBe(3000);
  });

  it("reads the reserve of the host, and refuses a bad value (AL-255)", () => {
    expect(hostReserveOf(undefined)).toBeUndefined();
    expect(hostReserveOf("")).toBeUndefined();
    expect(hostReserveOf("2048")).toBe(2048);
    expect(hostReserveOf("0")).toBe(0);
    expect(() => hostReserveOf("2g")).toThrow("ALERTS_HOST_RESERVE");
    expect(() => hostReserveOf("-1")).toThrow("0 or more");
  });

  it("puts the limit before the entry of the fold step", () => {
    const runtime = join("slot-a", "packages", "runtime");
    expect(foldStep(runtime, "home", "node", "files", 2268).args).toEqual(["--max-old-space-size=2268", join(runtime, "src", "main.ts"), "fold", "files"]);
  });
});

describe("the write of a private file (AL-220)", () => {
  it("reads the name, the source and the consent to a stop with no other copy", () => {
    expect(parseFilesArgs(["copy.json", "new.json"])).toEqual({ name: "copy.json", source: "new.json", alone: false });
    expect(parseFilesArgs(["parts/watches.json", "w.json", "--alone"])).toEqual({ name: "parts/watches.json", source: "w.json", alone: true });
    expect(parseFilesArgs(["secrets.env", "s.env"])?.name).toBe("secrets.env");
    // Only the private files of a start: no start marker, no last good set, no path out of the home folder.
    expect(parseFilesArgs(["start.good.json", "g.json"])).toBeUndefined();
    expect(parseFilesArgs(["parts/../copy.json", "x"])).toBeUndefined();
    expect(parseFilesArgs(["copy.json"])).toBeUndefined();
    expect(parseFilesArgs(["copy.json", "--alone"])).toBeUndefined();
    expect(parseFilesArgs(["copy.json", "x", "--page"])).toBeUndefined();
    expect(parseFilesArgs(["copy.json", "x", "--alone", "--alone"])).toBeUndefined();
  });

  it("reads the arguments of the held set of a sync (AL-179)", () => {
    expect(parseHeldArgs(["--held"])).toEqual({ alone: false });
    expect(parseHeldArgs(["--held", "--alone"])).toEqual({ alone: true });
    expect(parseHeldArgs(["--held", "--page"])).toBeUndefined();
    expect(parseHeldArgs(["--held", "--alone", "--alone"])).toBeUndefined();
    expect(parseHeldArgs(["copy.json", "x"])).toBeUndefined();
    // The one-file form refuses the flag as a name.
    expect(parseFilesArgs(["--held"])).toBeUndefined();
  });

  it("gives the path of the file in the home folder", () => {
    expect(privatePath("home", "copy.json")).toBe(join("home", "copy.json"));
    expect(privatePath("home", "parts/watches.json")).toBe(join("home", "parts", "watches.json"));
  });

  it("folds before the start when a key changes, and puts the old text back when the new files give no key", () => {
    const keys = { files: "6:a", good: "6:b" };
    expect(filesOutcome(keys, keys)).toBe("same");
    // The change of 2026-11-26: a new list of the sources that the copy leaves gives a new key of the files.
    expect(filesOutcome(keys, { ...keys, files: "6:c" })).toBe("fold");
    expect(filesOutcome(keys, { ...keys, good: null })).toBe("fold");
    expect(filesOutcome(undefined, keys)).toBe("fold");
    expect(filesOutcome(keys, undefined)).toBe("bad");
    expect(filesOutcome(undefined, undefined)).toBe("bad");
  });

  it("folds before the start for a new or changed source, which is not in the key, and not for a removed source (AL-306)", () => {
    const parts = { version: "11", "source API": "a", "source FEED": "b" };
    const keys = { files: "11:a", good: null, parts: { files: parts, good: null } };
    const next = (files: Record<string, string>) => ({ ...keys, parts: { files, good: null } });
    expect(filesOutcome(keys, keys)).toBe("same");
    expect(filesOutcome(keys, next({ ...parts, "source NEW": "c" }))).toBe("fold");
    expect(filesOutcome(keys, next({ ...parts, "source API": "z" }))).toBe("fold");
    expect(filesOutcome(keys, next({ version: "11", "source API": "a" }))).toBe("same");
  });
});

describe("the key step of a stage (AL-169)", () => {
  it("runs the mode key of the slot on the live home with the profile daemon", () => {
    const step = keyStep(join("slot", "packages", "runtime"), "home", "node");
    expect(step).toEqual({ program: "node", args: [join("slot", "packages", "runtime", "src", "main.ts"), "key"], env: { ALERTS_HOME: "home", SERVICE_PROFILE: "daemon" } });
  });

  it("reads the last line of the output, and refuses another form", () => {
    expect(startKeysOf('a line\n{"files":"3:a","good":null}\n')).toEqual({ files: "3:a", good: null });
    expect(startKeysOf('{"files":"3:a","good":"3:b"}')).toEqual({ files: "3:a", good: "3:b" });
    expect(startKeysOf("")).toBeUndefined();
    expect(startKeysOf("not json")).toBeUndefined();
    expect(startKeysOf('{"files":3,"good":null}')).toBeUndefined();
    expect(startKeysOf('{"files":"3:a","good":1}')).toBeUndefined();
    expect(startKeysOf("null")).toBeUndefined();
  });

  it("tells a change of the key of each set, and no line for the same keys", () => {
    const keys = { files: "3:a", good: "3:b" };
    expect(keyChange(keys, keys)).toEqual([]);
    expect(keyChange(keys, { files: "3:c", good: "3:b" })[0]).toContain("for the private files:");
    expect(keyChange(keys, { files: "3:a", good: "3:c" })[0]).toContain("for the last good set:");
    expect(keyChange(keys, { files: "3:c", good: "3:d" })[0]).toContain("the private files and the last good set");
    expect(keyChange(keys, { files: "3:c", good: "3:d" })[1]).toContain("deploy.ts fold");
    expect(keyChange({ files: "3:a", good: null }, { files: "3:a", good: null })).toEqual([]);
  });

  it("reads the parts of each key, and keeps the keys of the code before AL-244 with no parts", () => {
    expect(startKeysOf('{"files":"3:a","good":null,"parts":{"files":{"source a":"1"},"good":null}}')).toEqual({
      files: "3:a",
      good: null,
      parts: { files: { "source a": "1" }, good: null },
    });
    expect(startKeysOf('{"files":"3:a","good":null,"parts":{"files":{"source a":1},"good":null}}')).toEqual({ files: "3:a", good: null });
    expect(startKeysOf('{"files":"3:a","good":null,"parts":"x"}')).toEqual({ files: "3:a", good: null });
  });

  it("names each part that changes the key: a new, a removed and a changed source, an expectation and the fold version (AL-244)", () => {
    const before = { version: "7", "source a": "1", "source b": "2", "expectation e": "3" };
    const after = { version: "8", "source a": "1", "source b": "4", "source c": "5" };
    expect(partChanges(before, after)).toEqual(["the fold version (7 to 8)", "the source b", "the new source c", "the removed expectation e"]);
    expect(partChanges(before, before)).toEqual([]);
    const live = { files: "3:a", good: "3:b", parts: { files: before, good: before } };
    const next = { files: "3:c", good: "3:d", parts: { files: after, good: after } };
    const lines = keyChange(live, next);
    expect(lines[0]).toContain("the private files and the last good set");
    // The two sets have the same changes. The line names each change one time.
    expect(lines[1]).toBe("The parts that change: the fold version (7 to 8), the source b, the new source c, the removed expectation e.");
    expect(lines[2]).toContain("deploy.ts fold");
    // The live code before AL-244 gives no parts. Then the line of the parts is not there.
    expect(keyChange({ files: "3:a", good: "3:b" }, next)).toHaveLength(2);
  });

  it("names at most KEY_PARTS_NAMED parts, and counts the others", () => {
    const after = Object.fromEntries(Array.from({ length: KEY_PARTS_NAMED + 3 }, (_, index) => [`source s${String(index)}`, "1"]));
    const [, named] = keyChange({ files: "3:a", good: null, parts: { files: {}, good: null } }, { files: "3:c", good: null, parts: { files: after, good: null } });
    expect(named).toContain("the new source s0,");
    expect(named).toContain(`, and 3 more.`);
    expect(named).not.toContain(`source s${String(KEY_PARTS_NAMED)}`);
  });

  it("tells when a slot gave no keys", () => {
    expect(keyChange(undefined, { files: "3:a", good: null })[0]).toContain("cannot tell");
    expect(keyChange({ files: "3:a", good: null }, undefined)[0]).toContain("gave no key");
    expect(keyFolds(undefined, { files: "3:a", good: null })).toBe(true);
    expect(keyFolds({ files: "3:a", good: null }, undefined)).toBe(true);
  });

  it("reads the upgrades of the new code, and keeps the keys of the code before AL-239 with no upgrades", () => {
    expect(startKeysOf('{"files":"9:a","good":null,"upgrades":{"8":[],"7":["checkin"]}}')).toEqual({ files: "9:a", good: null, upgrades: { "8": [], "7": ["checkin"] } });
    expect(startKeysOf('{"files":"9:a","good":null,"upgrades":{"8":[1]}}')).toEqual({ files: "9:a", good: null });
  });
});

describe("a fold version change with an exact upgrade (AL-239)", () => {
  const live = { files: "8:a", good: "8:b" };
  const upgrades = { "8": [], "7": ["checkin"] };

  it("gives no fold step for a version change with an exact upgrade from the live version", () => {
    const next = { files: "9:a", good: "9:b", upgrades };
    expect(exactUpgrade(live, next)).toBe("8");
    expect(keyFolds(live, next)).toBe(false);
    const lines = keyChange(live, next);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("upgrades each snapshot of version 8 exactly");
    // A script of the deploy folds on the text of a changed key. The line of an upgrade does not hold that text.
    expect(lines[0]).not.toContain("snapshot key changes");
    expect(keyFolds({ files: "8:a", good: null }, { files: "9:a", good: null, upgrades })).toBe(false);
  });

  it("gives the fold step for a version change with no upgrade, an upgrade with new event types, or no upgrades", () => {
    expect(keyFolds(live, { files: "9:a", good: "9:b", upgrades: { "7": [] } })).toBe(true);
    expect(keyFolds({ files: "7:a", good: "7:b" }, { files: "9:a", good: "9:b", upgrades })).toBe(true);
    expect(keyFolds(live, { files: "9:a", good: "9:b" })).toBe(true);
  });

  it("gives the fold step when another part of a key changes too", () => {
    expect(keyFolds(live, { files: "9:c", good: "9:b", upgrades })).toBe(true);
    expect(keyFolds(live, { files: "9:a", good: "9:c", upgrades })).toBe(true);
    // The live code has no good set, and the new code has one: the next start has no old snapshot of that set.
    expect(keyFolds({ files: "8:a", good: null }, { files: "9:a", good: "9:b", upgrades })).toBe(true);
    // The same version, a changed source: no upgrade.
    expect(exactUpgrade(live, { files: "8:c", good: "8:b", upgrades })).toBeUndefined();
  });
});

describe("the sources of the next slot, which are not in the key (AL-306)", () => {
  const parts = { version: "11", "source a": "1", "source b": "2" };
  const at = (files: Record<string, string>) => ({ files: "11:x", good: null, parts: { files, good: null } });

  it("gives the fold step for a new or a changed source, and no fold step for a removed source", () => {
    expect(sourceChanges(at(parts), at(parts))).toEqual([]);
    expect(keyFolds(at(parts), at(parts))).toBe(false);
    expect(sourceChanges(at(parts), at({ ...parts, "source c": "3" }))).toEqual(["the new source c"]);
    expect(sourceChanges(at(parts), at({ ...parts, "source b": "4" }))).toEqual(["the source b"]);
    expect(keyFolds(at(parts), at({ ...parts, "source b": "4" }))).toBe(true);
    const removed = at({ version: "11", "source a": "1" });
    expect(sourceChanges(at(parts), removed)).toEqual([]);
    expect(keyFolds(at(parts), removed)).toBe(false);
    expect(keyChange(at(parts), removed)).toEqual([]);
  });

  it("gives a line of the sources and the line of a fold, with the same key", () => {
    const lines = keyChange(at(parts), at({ ...parts, "source c": "3" }));
    expect(lines[0]).toBe("The snapshot key stays, and the sources change: the new source c. A snapshot with a fetch of a new or changed source does not hold.");
    expect(lines[1]).toContain("deploy.ts fold");
    expect(lines.join(" ")).not.toContain("snapshot key changes");
  });

  it("upgrades exactly when the old key of the new code is the live key, and folds when the sources change in the same deploy", () => {
    const live = { files: "10:old", good: "10:oldgood" };
    const next = { files: "11:new", good: "11:newgood", upgrades: { "10": [] }, old: { files: { "10": "10:old" }, good: { "10": "10:oldgood" } } };
    expect(exactUpgrade(live, next)).toBe("10");
    expect(keyFolds(live, next)).toBe(false);
    // A new source changes the old key of the new code: the next start has no old snapshot of that key.
    expect(keyFolds(live, { ...next, old: { files: { "10": "10:other" }, good: { "10": "10:oldgood" } } })).toBe(true);
    // The new code before AL-306 gives no old keys: the rest of the two keys must be the same.
    expect(exactUpgrade(live, { files: "11:new", good: "11:newgood", upgrades: { "10": [] } })).toBeUndefined();
  });

  it("reads the old keys of each set, and keeps the keys of the code before AL-306 with no old keys", () => {
    expect(startKeysOf('{"files":"11:a","good":null,"old":{"files":{"10":"10:b"},"good":null}}')).toEqual({ files: "11:a", good: null, old: { files: { "10": "10:b" }, good: null } });
    expect(startKeysOf('{"files":"11:a","good":null,"old":{"files":{"10":1},"good":null}}')).toEqual({ files: "11:a", good: null });
  });
});

describe("the one deploy command (AL-186)", () => {
  it("reads the arguments of a deploy", () => {
    expect(parseDeployArgs(["f998797"])).toEqual({ commit: "f998797", page: false, alone: false });
    expect(parseDeployArgs(["f998797", "--alone", "--page"])).toEqual({ commit: "f998797", page: true, alone: true });
    expect(parseDeployArgs([])).toBeUndefined();
    expect(parseDeployArgs(["main"])).toBeUndefined();
    expect(parseDeployArgs(["f998797", "--page", "--page"])).toBeUndefined();
    expect(parseDeployArgs(["f998797", "--fast"])).toBeUndefined();
  });

  it("stops the runtime before the stage only on a host with too little free memory", () => {
    expect(stopBeforeStage({ available: STAGE_MEMORY_FLOOR - 1, swap: 2000 })).toBe(true);
    expect(stopBeforeStage({ available: STAGE_MEMORY_FLOOR, swap: 0 })).toBe(false);
  });

  it("reads the reads of the other copies from the status", () => {
    expect(copyReadsOf({ at: 1 })).toEqual([]);
    // A status of an older build has no field unsteadySince, thus the copy reads as steady (AL-204).
    expect(copyReadsOf({ copies: [{ copy: "b", readAt: 5 }, { copy: "c", readAt: null, unsteadySince: 4 }] })).toEqual([
      { copy: "b", readAt: 5, unsteadySince: null, deployUntil: null },
      { copy: "c", readAt: null, unsteadySince: 4, deployUntil: null },
    ]);
    expect(copyReadsOf({ copies: [{ copy: "b", readAt: "5" }] })).toBeUndefined();
    expect(copyReadsOf({ copies: [{ copy: "b", readAt: 5, unsteadySince: "4" }] })).toBeUndefined();
    // The end of a deploy mark (AL-208).
    expect(copyReadsOf({ copies: [{ copy: "b", readAt: 5, unsteadySince: null, deployUntil: 9 }] })).toEqual([{ copy: "b", readAt: 5, unsteadySince: null, deployUntil: 9 }]);
    expect(copyReadsOf({ copies: [{ copy: "b", readAt: 5, deployUntil: "9" }] })).toBeUndefined();
    expect(copyReadsOf({ copies: {} })).toBeUndefined();
    expect(copyReadsOf("text")).toBeUndefined();
  });

  it("stops the runtime only when each other copy had a recent read", () => {
    const now = 1_000_000;
    const read = (copy: string, readAt: number | null, unsteadySince: number | null = null, deployUntil: number | null = null): CopyReadStatus => ({ copy, readAt, unsteadySince, deployUntil });
    expect(stopRefusal([read("b", now - 10_000)], now, 60_000, false)).toBeUndefined();
    expect(stopRefusal([read("b", now - 10_000), read("c", now - 61_000)], now, 60_000, false)).toContain("The copies c had no read");
    expect(stopRefusal([read("b", null)], now, 60_000, true)).toContain("The copies b had no read");
    // A copy that started a short time ago is not steady, thus the second copy does not deploy yet (AL-204).
    expect(stopRefusal([read("b", now - 10_000), read("c", now - 5_000, now - 120_000)], now, 60_000, false)).toContain("The copies c are not steady");
    expect(stopRefusal([read("c", now - 5_000, now - 120_000)], now, 60_000, true)).toContain("not steady");
    // A runtime that does not answer is no copy that sends. A bad status refuses.
    expect(stopRefusal("down", now, 60_000, false)).toBeUndefined();
    expect(stopRefusal(undefined, now, 60_000, true)).toContain("no good list");
    // The only copy stops only with the consent of the operator.
    expect(stopRefusal([], now, 60_000, false)).toContain("--alone");
    expect(stopRefusal([], now, 60_000, true)).toBeUndefined();
  });

  it("does not stop the runtime while another copy deploys, or before a read after the mark of this deploy (AL-208)", () => {
    const now = 1_000_000;
    const read = (copy: string, readAt: number | null, deployUntil: number | null = null): CopyReadStatus => ({ copy, readAt, unsteadySince: null, deployUntil });
    expect(stopRefusal([read("b", now - 5_000, now + 60_000)], now, 60_000, false)).toContain("The copies b deploy at this time");
    // A mark that ended is no deploy.
    expect(stopRefusal([read("b", now - 5_000, now - 1)], now, 60_000, false)).toBeUndefined();
    // With the time of the mark of this deploy, each other copy needs a read after it.
    expect(stopRefusal([read("b", now - 5_000), read("c", now - 1_000)], now, 60_000, false, now - 3_000)).toContain("The copies b had no read after the deploy mark");
    expect(stopRefusal([read("b", null)], now, 60_000, false, now - 3_000)).toContain("had no read in the last");
    expect(stopRefusal([read("b", now - 1_000)], now, 60_000, false, now - 3_000)).toBeUndefined();
    // Two deploys that start at about the same time: each read after the own mark shows the mark of the other, thus both refuse.
    expect(stopRefusal([read("b", now - 1_000, now + DEPLOY_MARK_SPAN)], now, 60_000, false, now - 3_000)).toContain("deploy at this time");
  });

  it("reads the end of a deploy mark only while it did not end (AL-208)", () => {
    const now = 1_000_000;
    expect(deployMarkEnd(deployMarkText({ since: now - 1_000, until: now + DEPLOY_MARK_TAIL }), now)).toBe(now + DEPLOY_MARK_TAIL);
    expect(deployMarkEnd(deployMarkText({ since: now - 1_000, until: now }), now)).toBeUndefined();
    expect(deployMarkText({ since: 1, until: 2 })).toBe('{"since":1,"until":2}\n');
    for (const text of [undefined, "", "{", "[]", "null", '{"since":1}', '{"since":"1","until":2000000}', '{"since":3000000,"until":2000000}']) expect(deployMarkEnd(text, now)).toBeUndefined();
    expect(DEPLOY_MARK_FILE).toBe("deploying.json");
    expect(DEPLOY_MARK_TAIL).toBeGreaterThan(60_000);
  });

  it("stops a running runtime only for a fold", () => {
    expect(stepsAfterStage(true, false)).toEqual(["swap", "restart"]);
    expect(stepsAfterStage(true, true)).toEqual(["stop", "swap", "fold", "start"]);
    expect(stepsAfterStage(false, true)).toEqual(["swap", "fold", "start"]);
    expect(stepsAfterStage(false, false)).toEqual(["swap", "start"]);
  });

  it("checks the other copies before the swap when the steps take the runtime down, also for a restart (AL-204)", () => {
    expect(takesDown(stepsAfterStage(true, false))).toBe(true);
    expect(takesDown(stepsAfterStage(true, true))).toBe(true);
    expect(takesDown(stepsAfterStage(false, true))).toBe(false);
    expect(takesDown(stepsAfterStage(false, false))).toBe(false);
  });
});
