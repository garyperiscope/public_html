import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputRoot = path.join(projectRoot, 'dist');
const inputs = ['index.html', 'style.json', 'geo', 'svg', 'img', 'pwa', 'manus-routes.json'];

// A plain file copy preserves relative URLs for public_html, GitHub Pages,
// and other nested static hosts. No source rewrite or machine paths are emitted.
await rm(outputRoot, { recursive: true, force: true });
await mkdir(outputRoot, { recursive: true });
for (const input of inputs) {
  const source = path.join(projectRoot, input);
  const details = await stat(source);
  await cp(source, path.join(outputRoot, input), {
    recursive: details.isDirectory(),
    dereference: false,
    errorOnExist: true,
    force: false,
  });
}

async function countFiles(directory) {
  let count = 0;
  for (const item of await readdir(directory, { withFileTypes: true })) {
    if (item.isDirectory()) count += await countFiles(path.join(directory, item.name));
    else if (item.isFile()) count += 1;
  }
  return count;
}
console.log(`Static build complete: dist/ (${await countFiles(outputRoot)} files).`);
