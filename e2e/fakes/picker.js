// Stub for https://apis.google.com/js/api.js in the e2e browser (e2e/fixtures.ts): a fake
// `gapi.load("picker")` and `google.picker` whose dialog "picks" the next entry a spec queued in
// window.__e2ePicks (an array of files, or null for Cancel), drawn with Google's .picker-dialog DOM. Each open is logged in
// window.__e2ePickerOpened ({ title, views }) for assertions.
(function () {
  function DocsView(viewId) {
    this.viewId = viewId;
    this.mimeTypes = null;
    this.parent = null;
  }
  DocsView.prototype.setMimeTypes = function (m) { this.mimeTypes = m; return this; };
  DocsView.prototype.setParent = function (p) { this.parent = p; return this; };
  DocsView.prototype.setSelectFolderEnabled = function () { return this; };
  DocsView.prototype.setIncludeFolders = function () { return this; };
  DocsView.prototype.setMode = function () { return this; };
  DocsView.prototype.setEnableDrives = function (on) { this.drives = on; return this; };
  DocsView.prototype.setOwnedByMe = function (me) { this.ownedByMe = me; return this; };
  DocsView.prototype.setLabel = function (l) { this.label = l; return this; };

  function PickerBuilder() {
    this.views = [];
    this.title = "";
    this.cb = function () {};
    this.features = [];
    this.token = null;
  }
  PickerBuilder.prototype.enableFeature = function (f) { this.features.push(f); return this; };
  PickerBuilder.prototype.setOAuthToken = function (t) { this.token = t; return this; };
  ["setDeveloperKey", "setAppId", "setLocale"].forEach(function (m) {
    PickerBuilder.prototype[m] = function () { return this; };
  });
  PickerBuilder.prototype.addView = function (v) { this.views.push(v); return this; };
  PickerBuilder.prototype.setTitle = function (t) { this.title = t; return this; };
  PickerBuilder.prototype.setCallback = function (cb) { this.cb = cb; return this; };
  // Google's own DOM: a backdrop and an absolutely placed dialog whose inline top is measured from
  // the top of the document (as the real Picker does), holding the iframe at 100%.
  function renderDialog() {
    var bg = document.createElement("div");
    bg.className = "picker-dialog-bg";
    bg.style.cssText = "position:absolute;left:0;top:0;width:" + document.documentElement.scrollWidth + "px;height:" + document.documentElement.scrollHeight + "px;opacity:0.5;background:#fff;z-index:1000";
    var dialog = document.createElement("div");
    dialog.className = "picker-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-label", "Google Picker");
    dialog.style.cssText = "position:absolute;left:194px;top:314px;z-index:1001;background:#fff";
    var content = document.createElement("div");
    content.className = "picker-dialog-content";
    content.style.cssText = "width:1051px;height:652px";
    var frame = document.createElement("iframe");
    frame.className = "picker-frame";
    frame.setAttribute("title", "Google Picker");
    frame.setAttribute("width", "100%");
    frame.setAttribute("height", "100%");
    frame.style.border = "0";
    content.appendChild(frame);
    dialog.appendChild(content);
    document.body.appendChild(bg);
    document.body.appendChild(dialog);
    return function () { bg.remove(); dialog.remove(); };
  }

  PickerBuilder.prototype.build = function () {
    var self = this;
    var remove = function () {};
    return {
      setVisible: function (on) {
        if (!on) return;
        remove = renderDialog();
        window.__e2ePickerOpened = window.__e2ePickerOpened || [];
        window.__e2ePickerOpened.push({
          title: self.title,
          // The access token's account (the fake's `e2e-at:<email>`), never a real token.
          account: typeof self.token === "string" ? self.token.replace(/^e2e-at:/, "") : null,
          features: self.features,
          views: self.views.map(function (v) { return { viewId: v.viewId, mimeTypes: v.mimeTypes, parent: v.parent, drives: Boolean(v.drives), ownedByMe: v.ownedByMe === undefined ? null : v.ownedByMe, label: v.label || null }; }),
        });
        var picks = window.__e2ePicks || [];
        var next = picks.length ? picks.shift() : null;
        var answer = function () {
          self.cb(next ? { action: "picked", docs: next } : { action: "cancel" });
        };
        // window.__e2ePickerHold: stay open until the spec calls window.__e2ePickerRelease().
        if (window.__e2ePickerHold) window.__e2ePickerRelease = answer;
        else setTimeout(answer, 50);
      },
      dispose: function () { remove(); },
    };
  };

  window.google = window.google || {};
  window.gapi = {
    load: function (name, cb) {
      window.google.picker = {
        DocsView: DocsView,
        PickerBuilder: PickerBuilder,
        ViewId: { DOCS: "docs", FOLDERS: "folders" },
        Feature: { MULTISELECT_ENABLED: "multiselect", SUPPORT_DRIVES: "supportDrives" },
        Action: { PICKED: "picked", CANCEL: "cancel" },
        DocsViewMode: { LIST: "list" },
      };
      var done = typeof cb === "function" ? cb : cb.callback;
      setTimeout(done, 0);
    },
  };
})();
