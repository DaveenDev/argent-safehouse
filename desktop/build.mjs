// Build the installable desktop app: node desktop/build.mjs [--dir] [--node <path>] [--no-pty]
//   (default)   an installer for THIS operating system (NSIS .exe on Windows, .dmg on macOS, AppImage on Linux)
//   --dir       an unpacked app folder only (fast; what the smoke test uses)
//   --node P    ship this Node binary as the runtime. Default: the Node running this script, so node-pty, built here, matches it.
//   --no-pty    do not bundle node-pty (the Handler terminal will say it is unavailable)
// Run it on the OS you are building for: the Node runtime and node-pty are native.
// Output: desktop/dist/. Staging: desktop/.stage/ (both git-ignored).
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const STAGE = join(HERE, '.stage');

/** What goes into the payload (the code the app keeps at ~/argent-safehouse). An allowlist: data and secrets can never be swept in. */
export const PAYLOAD_DIRS = ['bin', 'hooks', 'wire', 'ops-room', 'agents'];
export const PAYLOAD_FILES = ['standing-orders.md', 'LICENSE'];
/** What goes into the Electron app itself. */
export const APP_FILES = ['main.mjs', 'preload.cjs', 'shell-core.mjs', 'payload.mjs', 'setup.mjs', 'wire-control.mjs', 'icon.png'];
/** Wire modules the shell imports (shell-core.mjs): console-core for Clearance, accounts for the fixed login commands. */
export const APP_WIRE_FILES = ['console-core.mjs', 'accounts.mjs'];

const skip = (src) => !/(^|[\\/])(node_modules|\.git|logs|\.argent-token|\.argent-console\.json|handler-todo\.json[^\\/]*)$/.test(src);

export function parseArgs(argv) {
  const o = { dir: false, pty: true, node: '' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') o.dir = true;
    else if (argv[i] === '--no-pty') o.pty = false;
    else if (argv[i] === '--node') o.node = argv[++i] ?? '';
    else throw new Error(`Unknown option: ${argv[i]}`);
  }
  return o;
}

/** Lay out .stage/ : app/ (Electron app), payload/ (code for ~/argent-safehouse), runtime/ (node). Returns the pieces. */
export function stage({ node = '', pty = true, platform = process.platform, log = console.log } = {}) {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  const dpkg = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8'));
  rmSync(STAGE, { recursive: true, force: true });
  const app = join(STAGE, 'app'), payload = join(STAGE, 'payload'), runtime = join(STAGE, 'runtime');
  mkdirSync(join(app, 'desktop'), { recursive: true }); mkdirSync(join(app, 'bin'), { recursive: true }); mkdirSync(join(app, 'wire'), { recursive: true });
  mkdirSync(payload, { recursive: true }); mkdirSync(runtime, { recursive: true });

  // the Electron app
  for (const f of APP_FILES) cpSync(join(HERE, f), join(app, 'desktop', f));
  cpSync(join(HERE, 'seed'), join(app, 'desktop', 'seed'), { recursive: true });
  cpSync(join(REPO, 'bin', 'launch.mjs'), join(app, 'bin', 'launch.mjs'));
  for (const f of APP_WIRE_FILES) cpSync(join(REPO, 'wire', f), join(app, 'wire', f));
  const version = pkg.version;
  writeFileSync(join(app, 'desktop', 'build-info.json'), JSON.stringify({ version, built: new Date().toISOString() }));
  writeFileSync(join(app, 'package.json'), JSON.stringify({
    name: 'argent-safehouse-desktop', productName: 'Argent Safehouse', version, description: pkg.description, author: 'Argent', license: pkg.license,
    type: 'module', main: 'desktop/main.mjs',
  }, null, 2));

  // the payload
  for (const d of PAYLOAD_DIRS) cpSync(join(REPO, d), join(payload, d), { recursive: true, filter: skip });
  for (const f of PAYLOAD_FILES) if (existsSync(join(REPO, f))) cpSync(join(REPO, f), join(payload, f));
  writeFileSync(join(payload, 'package.json'), JSON.stringify({ name: pkg.name, version, type: 'module', private: true, license: pkg.license, optionalDependencies: pkg.optionalDependencies }, null, 2));
  if (pty) {
    try {
      execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock'], { cwd: payload, stdio: 'inherit', shell: process.platform === 'win32' });
    } catch { log('! node-pty did not install; the app is built without it (the Handler terminal will be unavailable)'); }
    if (!existsSync(join(payload, 'node_modules', 'node-pty'))) log('! node-pty is not in the payload');
  }

  // the runtime: a real Node, the same one that built node-pty unless told otherwise
  const nodeBin = node ? resolve(node) : process.execPath;
  if (!existsSync(nodeBin) || !statSync(nodeBin).isFile()) throw new Error(`Node binary not found: ${nodeBin}`);
  const rn = platform === 'win32' ? 'node.exe' : 'node';
  cpSync(nodeBin, join(runtime, rn));
  if (node) log(`! runtime is ${nodeBin}; node-pty was built with ${process.version}, so they must be the same major version`);
  return { app, payload, runtime, runtimeFile: join(runtime, rn), version };
}

/** electron-builder config for a staged build. */
export function builderConfig({ s, platform = process.platform }) {
  return {
    appId: 'dev.daveen.argent-safehouse',
    productName: 'Argent Safehouse',
    directories: { app: s.app, output: join(HERE, 'dist'), buildResources: join(HERE, 'build') },
    asar: false,                                   // the app is plain ES modules; nothing to hide, and nothing for asar to break
    npmRebuild: false, nodeGypRebuild: false,      // the app has no native modules of its own (node-pty lives in the payload, built for the shipped Node)
    extraResources: [{ from: s.payload, to: 'payload' }, { from: s.runtime, to: 'runtime' }],
    files: ['**/*'],
    win: { target: [{ target: 'nsis', arch: ['x64'] }], signAndEditExecutable: false },
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true, createStartMenuShortcut: true },
    mac: { target: ['dmg'], category: 'public.app-category.developer-tools' },
    linux: { target: ['AppImage'], category: 'Development' },
    artifactName: `argent-safehouse-\${version}-\${os}-\${arch}.\${ext}`,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const s = stage(opts);
  console.log(`staged: app + payload + runtime (${s.version})`);
  const { build, Platform } = await import('electron-builder');
  const target = process.platform === 'win32' ? Platform.WINDOWS : process.platform === 'darwin' ? Platform.MAC : Platform.LINUX;
  const config = builderConfig({ s });
  const electronVersion = JSON.parse(readFileSync(join(HERE, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
  await build({ targets: target.createTarget(opts.dir ? 'dir' : undefined), config: { ...config, electronVersion }, publish: 'never' });
  console.log(`built: ${join(HERE, 'dist')}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
