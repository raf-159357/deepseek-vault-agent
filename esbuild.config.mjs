import esbuild from "esbuild";
import process from "process";
import { readFileSync } from "node:fs";

const prod = process.argv[2] === "production";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const fflateLicense = readFileSync(new URL("./node_modules/fflate/LICENSE", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const banner = `/*
DeepSeek Vault Agent v${pkg.version}
MIT · https://github.com/raf-159357/deepseek-vault-agent

fflate:
${fflateLicense}
*/`;

const context = await esbuild.context({
	banner: { js: banner },
	entryPoints: ["src/main.ts"],
	bundle: true,
	external: ["obsidian", "electron", "@codemirror/state", "@codemirror/view", "@codemirror/language", "@lezer/common", "@lezer/highlight"],
	format: "cjs",
	target: "es2018",
	logLevel: "info",
	sourcemap: prod ? false : "inline",
	treeShaking: true,
	outfile: "main.js",
	minify: prod,
});

if (prod) {
	await context.rebuild();
	await context.dispose();
	console.log("built main.js");
	process.exit(0);
} else {
	await context.watch();
}
