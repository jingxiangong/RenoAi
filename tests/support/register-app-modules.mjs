import { registerHooks } from "node:module";
import { after } from "node:test";

// Node's test runner executes the same TypeScript modules as the Next build.
const source = new URL("../../src/", import.meta.url);
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL?.startsWith(source.href)) return nextResolve(specifier, context);
    if (specifier === "server-only") return nextResolve("data:text/javascript,export{}", context);
    if (specifier.startsWith("@/")) specifier = new URL(specifier.slice(2), source).href;
    else if (!specifier.startsWith(".")) return nextResolve(specifier, context);
    if (!/\.(ts|tsx|js|mjs|json)$/.test(specifier)) specifier += ".ts";
    return nextResolve(specifier, context);
  },
});
after(() => hook.deregister());
