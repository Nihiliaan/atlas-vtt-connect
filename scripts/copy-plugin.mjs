import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ARTIFACTS = [
  { source: 'dist/main.js', target: 'main.js', required: true },
  { source: 'dist/styles.css', target: 'styles.css', required: false },
  { source: 'manifest.json', target: 'manifest.json', required: true },
];

/**
 * Copies built plugin artifacts into every vault listed in `ATLAS_DEV_VAULTS`
 * (delimited by `path.delimiter`) and ensures `.hotreload` is present.
 * Never creates new vaults; skips any directory whose `.obsidian` folder does not exist.
 */
export function copyPluginToDevVaults(projectRoot = process.cwd()) {
  const vaults = (process.env.ATLAS_DEV_VAULTS || '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);

  let copied = 0;
  for (const vaultRoot of vaults) {
    const obsidianDir = path.join(vaultRoot, '.obsidian');
    if (!existsSync(obsidianDir)) continue;
    const targetDir = path.join(obsidianDir, 'plugins', 'atlas-vtt-connect');
    mkdirSync(targetDir, { recursive: true });
    const marker = path.join(targetDir, '.hotreload');
    if (!existsSync(marker)) writeFileSync(marker, '');

    for (const item of ARTIFACTS) {
      const src = path.join(projectRoot, item.source);
      if (!existsSync(src)) {
        if (item.required) throw new Error(`Missing required artifact: ${src}`);
        continue;
      }
      copyFileSync(src, path.join(targetDir, item.target));
    }
    copied += 1;
    console.log(`[connect dev] Copied plugin artifacts to ${path.basename(vaultRoot)}`);
  }
  return copied;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('copy-plugin.mjs')) {
  copyPluginToDevVaults();
}
