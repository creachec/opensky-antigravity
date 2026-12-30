const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ADOBE_YEARS = [2028, 2027, 2026, 2025, 2024];
const CSXS_VERSIONS = [
  "CSXS.9",
  "CSXS.10",
  "CSXS.11",
  "CSXS.12",
  "CSXS.13",
  "CSXS.14",
  "CSXS.15",
];
const MODERN_CSXS = ["CSXS.11", "CSXS.12", "CSXS.13", "CSXS.14", "CSXS.15"];

function pathLibFor(platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function safeExists(fsImpl, target) {
  try {
    return Boolean(fsImpl.existsSync(target));
  } catch {
    return false;
  }
}

function safeReadText(fsImpl, target) {
  try {
    return String(fsImpl.readFileSync(target, "utf8"));
  } catch {
    return null;
  }
}

function safeReadDir(fsImpl, target) {
  try {
    return fsImpl.readdirSync(target);
  } catch {
    return [];
  }
}

function extractManifestVersion(xml) {
  if (typeof xml !== "string" || !xml) return null;
  const bundleMatch = /ExtensionBundleVersion\s*=\s*["']([^"']+)["']/.exec(xml);
  if (bundleMatch) return bundleMatch[1].trim();
  const extMatch = /<Extension\b[^>]*\bVersion\s*=\s*["']([^"']+)["']/.exec(
    xml,
  );
  if (extMatch) return extMatch[1].trim();
  return null;
}

function parseVersionTuple(name) {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(name || ""));
  if (!match) return null;
  return [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)];
}

function compareVersionDesc(a, b) {
  const va = parseVersionTuple(a);
  const vb = parseVersionTuple(b);
  if (!va && !vb) return String(b).localeCompare(String(a));
  if (!va) return 1;
  if (!vb) return -1;
  for (let i = 0; i < 3; i += 1) {
    if (va[i] !== vb[i]) return vb[i] - va[i];
  }
  return 0;
}

function cepExtensionsDirFor({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  const pathLib = pathLibFor(platform);
  if (platform === "win32") {
    const appData =
      env?.APPDATA || env?.AppData || pathLib.join(home, "AppData", "Roaming");
    return pathLib.join(appData, "Adobe", "CEP", "extensions");
  }
  if (platform === "darwin") {
    return pathLib.join(
      home,
      "Library",
      "Application Support",
      "Adobe",
      "CEP",
      "extensions",
    );
  }
  return pathLib.join(home, ".config", "Adobe", "CEP", "extensions");
}

function defaultWinRegistryRead(keyPath, valueName) {
  try {
    const out = execFileSync("reg.exe", ["query", keyPath, "/v", valueName], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000,
      shell: false,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const pattern = new RegExp(
      "\\b" + valueName + "\\s+REG_(?:SZ|DWORD|EXPAND_SZ)\\s+(.+)",
      "i",
    );
    const match = pattern.exec(out);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function defaultMacDefaultsRead(domain, keyName) {
  try {
    const out = execFileSync("defaults", ["read", domain, keyName], {
      encoding: "utf8",
      timeout: 3000,
      shell: false,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim();
  } catch {
    return null;
  }
}

function isDebugValueEnabled(value) {
  if (value === true || value === 1) return true;
  if (typeof value !== "string") return false;
  const trimmed = value.trim().toLowerCase();
  return trimmed === "1" || trimmed === "0x1" || trimmed === "true";
}

function isRunning(
  exeName,
  { platform = process.platform, execFileSyncImpl = execFileSync } = {},
) {
  if (typeof exeName !== "string" || !/^[A-Za-z0-9._ -]+$/.test(exeName)) {
    return false;
  }
  try {
    if (platform === "win32") {
      const out = execFileSyncImpl(
        "tasklist.exe",
        ["/FI", "IMAGENAME eq " + exeName, "/FO", "CSV", "/NH"],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 3000,
          shell: false,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      return String(out || "")
        .toLowerCase()
        .includes('"' + exeName.toLowerCase() + '"');
    }
    const out = execFileSyncImpl("pgrep", ["-f", exeName], {
      encoding: "utf8",
      timeout: 3000,
      shell: false,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return String(out || "").trim().length > 0;
  } catch {
    return false;
  }
}

function detectAppBinary({ kind, platform, env, fsImpl }) {
  const pathLib = pathLibFor(platform);
  if (platform === "win32") {
    const programFiles =
      env?.ProgramFiles || env?.PROGRAMFILES || "C:\\Program Files";
    for (const year of ADOBE_YEARS) {
      const exePath =
        kind === "aftereffects"
          ? pathLib.join(
              programFiles,
              "Adobe",
              "Adobe After Effects " + year,
              "Support Files",
              "AfterFX.exe",
            )
          : pathLib.join(
              programFiles,
              "Adobe",
              "Adobe Premiere Pro " + year,
              "Adobe Premiere Pro.exe",
            );
      if (safeExists(fsImpl, exePath)) {
        return {
          installed: true,
          version: String(year),
          year,
          exePath,
        };
      }
    }
    return { installed: false, version: null, year: null, exePath: null };
  }

  if (platform === "darwin") {
    for (const year of ADOBE_YEARS) {
      const appDir =
        kind === "aftereffects"
          ? pathLib.join("/Applications", "Adobe After Effects " + year)
          : pathLib.join("/Applications", "Adobe Premiere Pro " + year);
      const bundleName =
        kind === "aftereffects"
          ? "Adobe After Effects " + year + ".app"
          : "Adobe Premiere Pro " + year + ".app";
      const binaryName =
        kind === "aftereffects" ? "After Effects" : "Adobe Premiere Pro";
      const bundlePath = pathLib.join(appDir, bundleName);
      const binaryPath = pathLib.join(
        bundlePath,
        "Contents",
        "MacOS",
        binaryName,
      );
      if (safeExists(fsImpl, binaryPath)) {
        return {
          installed: true,
          version: String(year),
          year,
          exePath: binaryPath,
        };
      }
      if (safeExists(fsImpl, bundlePath)) {
        return {
          installed: true,
          version: String(year),
          year,
          exePath: bundlePath,
        };
      }
    }
    return { installed: false, version: null, year: null, exePath: null };
  }

  return { installed: false, version: null, year: null, exePath: null };
}

function detectAeScriptingAllowed({ platform, env, home, fsImpl }) {
  const pathLib = pathLibFor(platform);
  let baseDir = null;
  if (platform === "win32") {
    const appData =
      env?.APPDATA || env?.AppData || pathLib.join(home, "AppData", "Roaming");
    baseDir = pathLib.join(appData, "Adobe", "After Effects");
  } else if (platform === "darwin") {
    baseDir = pathLib.join(
      home,
      "Library",
      "Preferences",
      "Adobe",
      "After Effects",
    );
  }
  if (!baseDir || !safeExists(fsImpl, baseDir)) return null;

  const entries = safeReadDir(fsImpl, baseDir)
    .map((entry) => (typeof entry === "string" ? entry : entry.name))
    .filter((name) => /^\d+(?:\.\d+)*$/.test(name))
    .sort(compareVersionDesc);

  for (const versionDir of entries) {
    const dir = pathLib.join(baseDir, versionDir);
    const directFile = pathLib.join(dir, "Prefs-indep-general.txt");
    const candidates = [];
    if (safeExists(fsImpl, directFile)) {
      candidates.push(directFile);
    } else {
      const files = safeReadDir(fsImpl, dir)
        .map((entry) => (typeof entry === "string" ? entry : entry.name))
        .filter((name) => name.endsWith("Prefs-indep-general.txt"));
      for (const file of files) {
        candidates.push(pathLib.join(dir, file));
      }
    }
    for (const filePath of candidates) {
      const text = safeReadText(fsImpl, filePath);
      if (!text) continue;
      const match =
        /Pref_SCRIPTING_FILE_NETWORK_SECURITY["']?\s*=\s*["']?(\d+)/.exec(text);
      if (match) {
        return match[1] === "1";
      }
    }
  }
  return null;
}

function detectAdobeApps({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  fsImpl = fs,
  registryRead,
  checkRunning,
  bundledManifestPath,
} = {}) {
  const pathLib = pathLibFor(platform);

  const ae = detectAppBinary({ kind: "aftereffects", platform, env, fsImpl });
  const pr = detectAppBinary({ kind: "premiere", platform, env, fsImpl });

  const runCheck = (exeName) => {
    if (checkRunning === false) return false;
    if (typeof checkRunning === "function")
      return Boolean(checkRunning(exeName));
    return isRunning(exeName, { platform });
  };

  const aeExeName = platform === "win32" ? "AfterFX.exe" : "After Effects";
  const prExeName =
    platform === "win32" ? "Adobe Premiere Pro.exe" : "Adobe Premiere Pro";

  const aeRunning = ae.installed ? runCheck(aeExeName) : false;
  const prRunning = pr.installed ? runCheck(prExeName) : false;
  const scriptingAllowed = detectAeScriptingAllowed({
    platform,
    env,
    home,
    fsImpl,
  });

  const cepDir = cepExtensionsDirFor({ platform, env, home });
  const openskyCepPath = pathLib.join(cepDir, "OpenskyAdobeBridge");
  const installedManifestPath = pathLib.join(
    openskyCepPath,
    "CSXS",
    "manifest.xml",
  );
  const cepInstalled = safeExists(fsImpl, installedManifestPath);
  const installedXml = cepInstalled
    ? safeReadText(fsImpl, installedManifestPath)
    : null;
  const installedVersion = extractManifestVersion(installedXml);

  const defaultBundled = path.join(__dirname, "cep", "CSXS", "manifest.xml");
  const bundledPath = bundledManifestPath || defaultBundled;
  const bundledXml =
    safeReadText(fsImpl, bundledPath) ??
    (bundledManifestPath ? null : safeReadText(fs, bundledPath));
  const bundledVersion = extractManifestVersion(bundledXml);
  const upToDate = Boolean(
    cepInstalled &&
    installedVersion &&
    bundledVersion &&
    installedVersion === bundledVersion,
  );

  const versionsChecked = {};
  if (platform === "win32") {
    const reader =
      typeof registryRead === "function"
        ? registryRead
        : defaultWinRegistryRead;
    for (const ver of CSXS_VERSIONS) {
      const key = "HKCU\\Software\\Adobe\\" + ver;
      let val = null;
      try {
        val = reader(key, "PlayerDebugMode", ver);
      } catch {
        val = null;
      }
      versionsChecked[ver] = isDebugValueEnabled(val);
    }
  } else if (platform === "darwin") {
    const reader =
      typeof registryRead === "function"
        ? registryRead
        : defaultMacDefaultsRead;
    for (const ver of CSXS_VERSIONS) {
      const domain = "com.adobe." + ver;
      let val = null;
      try {
        val = reader(domain, "PlayerDebugMode", ver);
      } catch {
        val = null;
      }
      versionsChecked[ver] = isDebugValueEnabled(val);
    }
  }

  const debugModeEnabled = MODERN_CSXS.some((ver) =>
    Boolean(versionsChecked[ver]),
  );

  const mcpBridgeCep = safeExists(fsImpl, pathLib.join(cepDir, "MCPBridgeCEP"));

  return {
    aftereffects: {
      installed: ae.installed,
      version: ae.version,
      year: ae.year,
      exePath: ae.exePath,
      cliCapable: Boolean(ae.installed && ae.exePath),
      scriptingAllowed,
      running: aeRunning,
    },
    premiere: {
      installed: pr.installed,
      version: pr.version,
      year: pr.year,
      exePath: pr.exePath,
      running: prRunning,
    },
    cep: {
      installed: cepInstalled,
      upToDate,
      installedVersion,
      bundledVersion,
      path: openskyCepPath,
      debugModeEnabled,
      versionsChecked,
    },
    otherBridges: {
      mcpBridgeCep,
    },
  };
}

module.exports = {
  detectAdobeApps,
  isRunning,
  extractManifestVersion,
  ADOBE_YEARS,
  CSXS_VERSIONS,
};
