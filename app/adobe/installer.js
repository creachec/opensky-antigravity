const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { CSXS_VERSIONS, extractManifestVersion } = require("./detector");

const EXTENSION_DIR_NAME = "OpenskyAdobeBridge";
const EXPECTED_BUNDLE_ID = "com.opensky.adobe.bridge";

function defaultCepExtensionsDir({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  const pathLib = platform === "win32" ? path.win32 : path.posix;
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

function readVerifiedManifest(dirPath, label) {
  const manifestPath = path.join(dirPath, "CSXS", "manifest.xml");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      label + " does not contain CSXS/manifest.xml: " + manifestPath,
    );
  }
  const stat = fs.lstatSync(manifestPath);
  if (!stat.isFile()) {
    throw new Error(label + " manifest is not a regular file: " + manifestPath);
  }
  const xml = fs.readFileSync(manifestPath, "utf8");
  if (!xml.includes(EXPECTED_BUNDLE_ID)) {
    throw new Error(
      label + " manifest does not belong to " + EXPECTED_BUNDLE_ID + ".",
    );
  }
  return xml;
}

function copyDirSafe(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir);
  for (const name of entries) {
    if (name === "." || name === "..") continue;
    const srcPath = path.join(srcDir, name);
    const destPath = path.join(destDir, name);
    const stat = fs.lstatSync(srcPath);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      copyDirSafe(srcPath, destPath);
    } else if (stat.isFile()) {
      fs.writeFileSync(destPath, fs.readFileSync(srcPath));
    }
  }
}

function defaultWinRegistryWrite(keyPath, valueName, valueData) {
  execFileSync(
    "reg.exe",
    [
      "add",
      keyPath,
      "/v",
      valueName,
      "/t",
      "REG_SZ",
      "/d",
      String(valueData),
      "/f",
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

function defaultMacDefaultsWrite(domain, keyName, valueData) {
  execFileSync("defaults", ["write", domain, keyName, String(valueData)], {
    encoding: "utf8",
    timeout: 5000,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function enableCepPlayerDebugMode({ platform, registryWrite }) {
  let updated = 0;
  if (platform === "win32") {
    const writer =
      typeof registryWrite === "function"
        ? registryWrite
        : defaultWinRegistryWrite;
    for (const ver of CSXS_VERSIONS) {
      const key = "HKCU\\Software\\Adobe\\" + ver;
      writer(key, "PlayerDebugMode", "1", ver);
      updated += 1;
    }
    return updated > 0;
  }
  if (platform === "darwin") {
    const writer =
      typeof registryWrite === "function"
        ? registryWrite
        : defaultMacDefaultsWrite;
    for (const ver of CSXS_VERSIONS) {
      const domain = "com.adobe." + ver;
      writer(domain, "PlayerDebugMode", "1", ver);
      updated += 1;
    }
    return updated > 0;
  }
  return false;
}

function installAdobeBridge({
  sourceDir = path.join(__dirname, "cep"),
  targetBaseDir,
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  enableDebugMode = true,
  registryWrite,
} = {}) {
  if (!sourceDir || !fs.existsSync(sourceDir)) {
    throw new Error("Adobe bridge source directory not found: " + sourceDir);
  }
  const srcStat = fs.statSync(sourceDir);
  if (!srcStat.isDirectory()) {
    throw new Error("Adobe bridge source path is not a directory.");
  }

  const manifestXml = readVerifiedManifest(
    sourceDir,
    "Adobe bridge source directory",
  );
  const version = extractManifestVersion(manifestXml) || "0.0.0";

  const baseDir = targetBaseDir
    ? path.resolve(targetBaseDir)
    : defaultCepExtensionsDir({ platform, env, home });
  const installedPath = path.join(baseDir, EXTENSION_DIR_NAME);

  if (
    path.basename(installedPath) !== EXTENSION_DIR_NAME ||
    path.dirname(installedPath) !== baseDir
  ) {
    throw new Error("Refusing to install outside target CEP extensions path.");
  }

  fs.mkdirSync(baseDir, { recursive: true });

  if (fs.existsSync(installedPath)) {
    const existingStat = fs.lstatSync(installedPath);
    if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) {
      throw new Error(
        "Refusing to overwrite non-directory or symlink at " + installedPath,
      );
    }
    const existingManifest = path.join(installedPath, "CSXS", "manifest.xml");
    if (fs.existsSync(existingManifest)) {
      readVerifiedManifest(installedPath, "Existing target directory");
    }
    fs.rmSync(installedPath, { recursive: true, force: true });
  }

  copyDirSafe(sourceDir, installedPath);

  let debugModeUpdated = false;
  if (enableDebugMode) {
    debugModeUpdated = enableCepPlayerDebugMode({ platform, registryWrite });
  }

  return {
    ok: true,
    installedPath,
    version,
    debugModeUpdated,
    restartHint:
      "Restart After Effects and Premiere Pro, then open Window > Extensions > Opensky Studio Bridge.",
  };
}

function uninstallAdobeBridge({
  targetBaseDir,
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  const baseDir = targetBaseDir
    ? path.resolve(targetBaseDir)
    : defaultCepExtensionsDir({ platform, env, home });
  const targetDir = path.join(baseDir, EXTENSION_DIR_NAME);

  if (
    path.basename(targetDir) !== EXTENSION_DIR_NAME ||
    path.dirname(targetDir) !== baseDir
  ) {
    throw new Error(
      "Refusing to uninstall outside target CEP extensions path.",
    );
  }

  if (!fs.existsSync(targetDir)) {
    return { ok: true, removed: false, path: targetDir };
  }

  const stat = fs.lstatSync(targetDir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(
      "Refusing to remove symlink or non-directory at " + targetDir,
    );
  }

  readVerifiedManifest(targetDir, "Target Adobe bridge directory");
  fs.rmSync(targetDir, { recursive: true, force: true });

  return { ok: true, removed: true, path: targetDir };
}

module.exports = {
  defaultCepExtensionsDir,
  installAdobeBridge,
  uninstallAdobeBridge,
  EXTENSION_DIR_NAME,
  EXPECTED_BUNDLE_ID,
};
