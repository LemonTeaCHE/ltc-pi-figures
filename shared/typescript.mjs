import { createJiti } from "jiti";

let loader;

export function loadTypeScript(specifier, aliases = {}) {
	loader ??= createJiti(import.meta.url, { fsCache: false, tryNative: true, alias: aliases });
	return loader.import(specifier);
}
