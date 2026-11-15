/**
 * @role The one hook that lets a Node script load src/ as it ships: imported first, it adds `.ts`
 *   to a relative specifier that fails without one, the way Vite resolves src/'s own imports, so a
 *   script reads the shipped files rather than copies of them.
 *
 * It applies to what loads after it, and a static import is resolved before any line of the module
 * that names it runs. So a script imports this statically and src/ through `await import()`.
 */
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND" || !specifier.startsWith(".")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});
