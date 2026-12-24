import { scanAll } from '../src/services/scanner';
const roots = process.argv.slice(2);
scanAll(roots).then((items) => {
  const counts: Record<string, number> = {};
  for (const i of items) { counts[`${i.tool}/${i.kind}`] = (counts[`${i.tool}/${i.kind}`] ?? 0) + 1; }
  console.log(counts);
  if (process.env.VERBOSE) for (const i of items) console.log(i.tool, i.kind, i.scope, i.name, i.path, i.problems.join('; '));
});
