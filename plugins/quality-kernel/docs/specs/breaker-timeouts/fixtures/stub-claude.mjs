// Contract-owned fixture: fake `claude` for --claude-bin (via the per-run wrapper written by
// qa-probe.mjs, which bakes in QK_T and QK_STUB). The coder must not edit it.
// QK_STUB = "3" -> [VEC,VEC,VEC] · "1" -> [VEC] · "V" -> [VEC404,VEC,VEC]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const T = process.env.QK_T;
const input = readFileSync(0, "utf8");
writeFileSync(join(T, "author-stdin.txt"), input);
writeFileSync(join(T, "author-cwd.txt"), process.cwd());
writeFileSync(join(T, "claude-ran"), "");
const vec = (status) => ({ invariant: "INV-1", http: { requests: [{ method: "GET", path: "/" }], expect: { status } } });
const set = { 3: [vec(200), vec(200), vec(200)], 1: [vec(200)], V: [vec(404), vec(200), vec(200)] }[process.env.QK_STUB];
process.stdout.write(JSON.stringify({ result: "```json\n" + JSON.stringify(set) + "\n```" }) + "\n");
