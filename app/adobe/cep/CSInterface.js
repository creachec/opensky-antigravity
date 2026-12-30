/* Minimal MIT-clean Adobe CEP bridge wrapper around window.__adobe_cep__. */
(function (root) {
  "use strict";

  const SystemPath = Object.freeze({
    USER_DATA: "userData",
    COMMON_FILES: "commonFiles",
    MY_DOCUMENTS: "myDocuments",
    APPLICATION: "application",
    EXTENSION: "extension",
    HOST_APPLICATION: "hostApplication",
  });

  function CSEvent(type, scope, appId, extensionId) {
    this.type = type;
    this.scope = scope || "APPLICATION";
    this.appId = appId || "";
    this.extensionId = extensionId || "";
    this.data = "";
  }

  function normalizeSystemPath(rawPath) {
    if (typeof rawPath !== "string" || !rawPath) return "";
    let out = rawPath;
    if (out.startsWith("file://")) {
      try {
        out = decodeURIComponent(out.slice("file://".length));
      } catch {
        out = out.slice("file://".length);
      }
      if (/^\/[A-Za-z]:/.test(out)) out = out.slice(1);
    }
    return out;
  }

  function CSInterface(cepBridge) {
    this._cep =
      cepBridge ||
      (root && root.__adobe_cep__) ||
      (typeof window !== "undefined" ? window.__adobe_cep__ : null) ||
      null;
  }

  CSInterface.prototype._bridge = function () {
    if (this._cep) return this._cep;
    if (root && root.__adobe_cep__) return root.__adobe_cep__;
    if (typeof window !== "undefined" && window.__adobe_cep__)
      return window.__adobe_cep__;
    return null;
  };

  CSInterface.prototype.getHostEnvironment = function () {
    const cep = this._bridge();
    if (!cep || typeof cep.getHostEnvironment !== "function") return null;
    try {
      const raw = cep.getHostEnvironment();
      if (!raw) return null;
      if (typeof raw === "string") return JSON.parse(raw);
      if (typeof raw === "object") return raw;
      return null;
    } catch {
      return null;
    }
  };

  CSInterface.prototype.getSystemPath = function (pathType) {
    const cep = this._bridge();
    if (!cep || typeof cep.getSystemPath !== "function") return "";
    try {
      return normalizeSystemPath(cep.getSystemPath(pathType));
    } catch {
      return "";
    }
  };

  CSInterface.prototype.getExtensionID = function () {
    const cep = this._bridge();
    if (!cep) return "";
    try {
      if (typeof cep.getExtensionId === "function")
        return String(cep.getExtensionId() || "");
      if (typeof cep.getExtensionID === "function")
        return String(cep.getExtensionID() || "");
    } catch {
      return "";
    }
    return "";
  };

  CSInterface.prototype.evalScript = function (script, callback) {
    const cep = this._bridge();
    const done = typeof callback === "function" ? callback : function () {};
    if (!cep || typeof cep.evalScript !== "function") {
      done("EvalScript error.");
      return;
    }
    try {
      cep.evalScript(String(script), done);
    } catch {
      done("EvalScript error.");
    }
  };

  CSInterface.prototype.addEventListener = function (type, listener, obj) {
    const cep = this._bridge();
    if (!cep || typeof cep.addEventListener !== "function") return;
    cep.addEventListener(type, listener, obj);
  };

  CSInterface.prototype.removeEventListener = function (type, listener, obj) {
    const cep = this._bridge();
    if (!cep || typeof cep.removeEventListener !== "function") return;
    cep.removeEventListener(type, listener, obj);
  };

  CSInterface.prototype.dispatchEvent = function (event) {
    const cep = this._bridge();
    if (!cep || typeof cep.dispatchEvent !== "function") return;
    if (event && typeof event.data === "object" && event.data !== null) {
      event.data = JSON.stringify(event.data);
    }
    cep.dispatchEvent(event);
  };

  CSInterface.prototype.getOSInformation = function () {
    const cep = this._bridge();
    if (!cep || typeof cep.getOSInformation !== "function") return "";
    try {
      return String(cep.getOSInformation() || "");
    } catch {
      return "";
    }
  };

  if (root) {
    root.CSInterface = CSInterface;
    root.SystemPath = SystemPath;
    root.CSEvent = CSEvent;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      CSInterface,
      SystemPath,
      CSEvent,
      normalizeSystemPath,
    };
  }
})(typeof window !== "undefined" ? window : globalThis);
