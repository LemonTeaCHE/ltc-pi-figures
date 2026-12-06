declare module "proper-lockfile" {
	interface LockOptions {
		realpath?: boolean;
		stale?: number;
		update?: number;
		retries?: number;
	}
	const lockfile: { lockSync(path: string, options?: LockOptions): () => void };
	export default lockfile;
}
