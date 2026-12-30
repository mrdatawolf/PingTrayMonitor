const fs = require('fs');
const path = require('path');
const { FusesPlugin } = require('@electron-forge/plugin-fuses');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');
const packageJson = require('./package.json');

// The Vite plugin packages only what it bundled. Native modules can't be
// bundled, so these are copied, along with what they need.
const NATIVE_MODULES = ['serialport'];

function copyModules(names, from, buildPath, target, done = new Set()) {
  for (const name of names) {
    // Found as Node does: in the nearest node_modules, going up.
    let base = from;
    while (!fs.existsSync(path.join(base, 'node_modules', name, 'package.json'))) {
      if (base === __dirname) throw new Error(`${name} isn't installed: run "npm ci"`);
      base = path.dirname(base);
    }
    const dir = path.join(base, 'node_modules', name);
    if (done.has(dir)) continue;
    done.add(dir);
    const native = fs.existsSync(path.join(dir, 'binding.gyp'));
    fs.cpSync(dir, path.join(buildPath, path.relative(__dirname, dir)), {
      recursive: true,
      filter: (file) => {
        const [top, prebuild] = path.relative(dir, file).split(path.sep);
        // Not what was compiled for this computer, nor what's for others.
        // Names are like win32-x64 or darwin-x64+arm64.
        if (top === 'prebuilds' && prebuild) {
          const [platform, archs] = prebuild.split('-');
          return platform === target.platform && archs.split('+').includes(target.arch);
        }
        const compiled = native && (top === 'build' || top === 'bin');
        return top !== 'node_modules' && !compiled;
      },
    });
    const { dependencies = {} } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    copyModules(Object.keys(dependencies), dir, buildPath, target, done);
  }
}

module.exports = {
  packagerConfig: {
    name: 'PingTrayMonitor',
    appId: 'com.biztech.ping-tray-monitor',
    asar: { unpack: '**/*.node' }, // Windows can't load these from inside the archive
  },
  // It comes with builds that work in Electron, so no compiler is needed.
  rebuildConfig: { ignoreModules: ['@serialport/bindings-cpp'] },
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      platforms: ['win32'],
      config: {
        name: 'PingTrayMonitor',
        authors: 'Trust Biz Tech',
        setupExe: 'PingTrayMonitor-Setup.exe',
        noMsi: true,
      },
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin', 'linux'],
    },
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-vite',
      config: {
        build: [
          { entry: 'electron/main.js',    config: 'vite.main.config.js',    target: 'main' },
          { entry: 'electron/preload.js', config: 'vite.preload.config.js', target: 'preload' },
          { entry: 'electron/icons.js',   config: 'vite.main.config.js',    target: 'main' },
        ],
        renderer: [
          { name: 'main_window', config: 'vite.renderer.config.js' },
        ],
      },
    },
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
      [FuseV1Options.OnlyLoadAppFromAsar]: false,
    }),
  ],
  hooks: {
    packageAfterCopy: async (_config, buildPath, _electronVersion, platform, arch) => {
      copyModules(NATIVE_MODULES, __dirname, buildPath, { platform, arch });
    },
    postMake: async (forgeConfig, makeResults) => {
      const distributeDir = path.resolve(__dirname, 'distribute');
      fs.mkdirSync(distributeDir, { recursive: true });

      const versionTag = packageJson.version.replace(/\./g, '_');

      for (const result of makeResults) {
        if (result.platform !== 'win32') continue;

        const setupExe = result.artifacts.find((artifact) => artifact.toLowerCase().endsWith('.exe'));
        if (!setupExe) continue;

        const dest = path.join(distributeDir, `PingTray-${versionTag}.exe`);
        fs.copyFileSync(setupExe, dest);
        console.log(`[postMake] Copied installer to ${dest}`);
      }

      return makeResults;
    },
  },
};
