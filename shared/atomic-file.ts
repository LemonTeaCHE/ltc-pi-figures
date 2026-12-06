import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import lockfile from "proper-lockfile";

function recoverProcessLock(path: string): void {
	try {
		const before = lstatSync(path);
		if (!before.isFile() || before.size > 32) return;
		const owner = Number(readFileSync(path, "utf8").trim());
		if (!Number.isSafeInteger(owner) || owner <= 0) return;
		try { process.kill(owner, 0); return; }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") return; }
		const current = lstatSync(path);
		if (current.ino === before.ino && current.dev === before.dev && current.mtimeMs === before.mtimeMs) unlinkSync(path);
	} catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

export function atomicFileTransaction<T>(path: string, prepare: () => { content: string; value: T }): T {
	mkdirSync(dirname(path), { recursive: true });
	recoverProcessLock(`${path}.lock`);
	const release = lockfile.lockSync(path, { realpath: false, stale: 5_000, update: 1_000, retries: 0 });
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		const { content, value } = prepare();
		const fd = openSync(temporary, "wx", 0o600);
		try { writeFileSync(fd, content, "utf-8"); fsyncSync(fd); }
		finally { closeSync(fd); }
		renameSync(temporary, path);
		return value;
	} finally {
		try { unlinkSync(temporary); } catch {}
		release();
	}
}
