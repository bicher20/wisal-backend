import express from 'express';

/**
 * Liste des routes montées par l'application, lue dans Express lui-même. Express 5 ne garde pas le chemin de montage d'un
 * sous-routeur : il est noté ici au moment du `use`. À importer AVANT l'application (premier import du fichier de test).
 */
type Layer = { route?: { path: string | string[]; methods: Record<string, boolean> }; handle: unknown };
type RouterLike = { stack: Layer[] };
type Mount = { parent: unknown; path: string; child: RouterLike };
const mounts: Mount[] = [];

const isRouter = (h: unknown): h is RouterLike => typeof h === 'function' && Array.isArray((h as unknown as RouterLike).stack);
const proto = express.Router.prototype as { use: (...args: unknown[]) => unknown };
const use = proto.use;
proto.use = function (this: unknown, ...args: unknown[]) {
  const path = typeof args[0] === 'string' ? args[0] : '';
  for (const child of args.flat().filter(isRouter)) mounts.push({ parent: this, path, child });
  return use.apply(this, args);
};

/** `{ method, path }` de chaque route de `root` et de ses sous-routeurs. */
export function routesOf(root: unknown, prefix = ''): { method: string; path: string }[] {
  const own = (root as RouterLike).stack.flatMap((l) => (l.route ? [l.route.path].flat().flatMap((p) => Object.keys(l.route!.methods).map((method) => ({ method, path: prefix + (p === '/' ? '' : p) }))) : []));
  return [...own, ...mounts.filter((m) => m.parent === root).flatMap((m) => routesOf(m.child, prefix + m.path))];
}
