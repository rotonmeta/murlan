// tests/tooling/claudeMdScope.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { trackedFiles } from "../helpers/trackedFiles.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

const BUDGET: Record<string, number> = {
  "CLAUDE.md": 1000,
  "components/CLAUDE.md": 700,
  "server/CLAUDE.md": 700,
  "tests/CLAUDE.md": 400,
  "docs/MAP.md": 600,
  ".claude/commands/queue.md": 2200,
};

// A term belongs to the file whose directory its reader is already in: the root file is
// loaded on every turn, the nested ones only when that directory is being read.
const OWNED: Record<string, string[]> = {
  "components/CLAUDE.md": ["CARD_W", "zIndex", "Layer.felt", "landsAt", "a11yHidden", "supportedOrientations"],
  "server/CLAUDE.md": ["schemaDdl", "DEDUPE_ON_BOOT", "tablesFilter", "bootEnv", "deploy/runtime.json"],
};

for (const [file, budget] of Object.entries(BUDGET)) {
  test(`${file} is within its budget`, () => {
    assert.ok(words(read(file)) <= budget, `${file} is ${words(read(file))} words, budget ${budget}`);
  });
}

test("a scoped term is stated in exactly one CLAUDE.md", () => {
  const bodies = Object.keys(BUDGET).map((f) => [f, read(f)] as const);
  const strays: string[] = [];
  for (const [owner, terms] of Object.entries(OWNED)) {
    for (const term of terms) {
      for (const [file, body] of bodies) {
        if (file !== owner && body.includes(term)) strays.push(`${term} in ${file}, owned by ${owner}`);
      }
    }
  }
  assert.deepEqual(strays, []);
});

// Context budget: an agent file is paid for in every session that loads it, and an
// @import is paid for in full at load time, where a plain pointer costs one line
// until its trigger fires. AGENTS.md is a pointer to CLAUDE.md, never a second copy.
const ROOT_LINE_LIMIT = 120;
const NESTED_LINE_LIMIT = 100;
const IMPORT_BYTE_LIMIT = 1024;

const agentFiles = trackedFiles(root, ":(glob)**/CLAUDE.md", ":(glob)**/AGENTS.md").sort();

const lineCount = (s: string) => (s === "" ? 0 : s.split("\n").length - (s.endsWith("\n") ? 1 : 0));

// Imports are not expanded inside code spans or fenced blocks, so neither is scanned.
function importTargets(body: string): string[] {
  const prose = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  return [...prose.matchAll(/(?:^|[\s(])@((?:~\/|\.\.?\/|[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)*\.[A-Za-z0-9]+)/gm)].map(
    (m) => m[1]
  );
}

// Ten shared words in a row is a copied passage, however it was rewrapped; a pointer
// line naming the other file shares no such run.
function sharedPassage(a: string, b: string): string | null {
  const tokens = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const shingles = (s: string) => {
    const t = tokens(s);
    return new Set(t.slice(0, Math.max(0, t.length - 9)).map((_, i) => t.slice(i, i + 10).join(" ")));
  };
  const inB = shingles(b);
  return [...shingles(a)].find((s) => inB.has(s)) ?? null;
}

test("the context-budget scan finds the root agent files it guards", () => {
  assert.ok(agentFiles.includes("CLAUDE.md") && agentFiles.includes("AGENTS.md"), agentFiles.join(", "));
  assert.equal(lineCount("a\nb\n"), 2);
  assert.deepEqual(importTargets("`@docs/MAP.md` in code, @docs/MAP.md imported, @scope/pkg named"), [
    "docs/MAP.md",
  ]);
  assert.ok(
    sharedPassage("one two three four five six seven eight nine ten", "x one two three four five six seven eight nine ten y")
  );
  assert.equal(sharedPassage("Read CLAUDE.md first.", "Read CLAUDE.md first, it is the entry point."), null);
});

test(`root agent files are at most ${ROOT_LINE_LIMIT} lines, nested at most ${NESTED_LINE_LIMIT}`, () => {
  const over = agentFiles
    .map((f) => [f, lineCount(read(f)), f.includes("/") ? NESTED_LINE_LIMIT : ROOT_LINE_LIMIT] as const)
    .filter(([, lines, limit]) => lines > limit)
    .map(([f, lines, limit]) => `${f} is ${lines} lines, limit ${limit}`);
  assert.deepEqual(over, []);
});

test(`no agent file @imports a file over ${IMPORT_BYTE_LIMIT} bytes`, () => {
  const bad: string[] = [];
  for (const file of agentFiles) {
    for (const target of importTargets(read(file))) {
      const resolved = target.startsWith("~/")
        ? path.join(os.homedir(), target.slice(2))
        : path.resolve(root, path.dirname(file), target);
      if (!existsSync(resolved)) bad.push(`${file} imports missing ${target}`);
      else if (statSync(resolved).size > IMPORT_BYTE_LIMIT)
        bad.push(`${file} imports ${target} (${statSync(resolved).size} bytes); point at it instead`);
    }
  }
  assert.deepEqual(bad, []);
});

test("no AGENTS.md duplicates a CLAUDE.md body", () => {
  const dupes: string[] = [];
  for (const agents of agentFiles.filter((f) => f.endsWith("AGENTS.md"))) {
    for (const claude of agentFiles.filter((f) => f.endsWith("CLAUDE.md"))) {
      const shared = sharedPassage(read(agents), read(claude));
      if (shared) dupes.push(`${agents} copies ${claude}: "${shared}…"`);
    }
  }
  assert.deepEqual(dupes, []);
});
