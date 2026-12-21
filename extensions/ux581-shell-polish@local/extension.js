import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';

const HOME = GLib.get_home_dir();
const BIN_DIR = GLib.build_filenamev([HOME, '.local', 'bin']);
const STEAMAPPS_DIR = GLib.build_filenamev([HOME, '.local', 'share', 'Steam', 'steamapps']);

const SHELL_IFACE = `<node>
  <interface name="org.ux581.ShellPolish">
    <method name="SyncSteamApps"/>
  </interface>
</node>`;

export default class Ux581ShellPolishExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._timeouts = new Set();
        this._origNames = new Map();
        this._origMenuNames = new Map();
        this._hiddenSigs = new Map();
        this._qsSigs = [];
        this._settingsSigs = [];
        this._qsBusy = false;
        this._origNewForPath = null;
        this._steamMonitor = null;
        this._steamSig = 0;
        this._steamDebounceId = 0;
        this._a11yActor = null;
        this._a11ySig = 0;
        this._a11yDestroySig = 0;
        this._qsGrid = null;
        this._qsGridDestroySig = 0;
        this._qsArrangeTimerId = 0;

        this._dbus = Gio.DBusExportedObject.wrapJSObject(SHELL_IFACE, this);
        this._dbus.export(Gio.DBus.session, '/org/ux581/ShellPolish');

        this._ism = Keyboard.getInputSourceManager();
        this._ismSig = this._ism?.connect('sources-changed', () => this._syncInputNames()) ?? 0;
        this._syncInputNames();

        this._hookQuickSettings();
        this._syncScreenshotRedirect();
        this._syncA11yIcon();
        if (this._settings.get_boolean('auto-sync-steam-apps'))
            this._startSteamWatch();

        const qsKeys = [
            'qs-filter-enabled', 'qs-show-wifi', 'qs-show-bluetooth', 'qs-show-keyboard',
            'qs-show-power', 'qs-show-dark-style', 'qs-show-night-light', 'qs-show-airplane',
            'qs-show-dnd', 'qs-show-others',
        ];
        for (const k of qsKeys) {
            this._settingsSigs.push(this._settings.connect(`changed::${k}`, () => this._arrangeQuickSettings()));
        }
        this._settingsSigs.push(this._settings.connect('changed::clean-layout-names', () => this._syncInputNames()));
        this._settingsSigs.push(this._settings.connect('changed::english-screenshots-dir', () => this._syncScreenshotRedirect()));
        this._settingsSigs.push(this._settings.connect('changed::hide-a11y-icon', () => this._syncA11yIcon()));
        this._settingsSigs.push(this._settings.connect('changed::auto-sync-steam-apps', () => {
            if (this._settings.get_boolean('auto-sync-steam-apps'))
                this._startSteamWatch();
            else
                this._stopSteamWatch();
        }));
    }

    disable() {
        this._restoreA11yIcon();
        this._stopSteamWatch();
        this._disableScreenshotRedirect();
        if (this._qsArrangeTimerId) {
            GLib.Source.remove(this._qsArrangeTimerId);
            this._qsArrangeTimerId = 0;
        }
        if (this._timeouts) {
            for (const id of this._timeouts) GLib.Source.remove(id);
            this._timeouts.clear();
            this._timeouts = null;
        }
        for (const id of this._settingsSigs) {
            try { this._settings.disconnect(id); } catch (_e) {}
        }
        this._settingsSigs = [];
        if (this._ismSig && this._ism) {
            this._ism.disconnect(this._ismSig);
            this._ismSig = 0;
        }
        this._restoreInputNames();
        if (this._qsGrid && this._qsGridDestroySig) {
            try { this._qsGrid.disconnect(this._qsGridDestroySig); } catch (_e) {}
            this._qsGridDestroySig = 0;
        }
        this._qsGrid = null;
        for (const [obj, id] of this._qsSigs) {
            try { obj.disconnect(id); } catch (_e) {}
        }
        this._qsSigs = [];
        this._unlockAllHidden();
        this._dbus?.unexport();
        this._dbus = null;
        this._ism = null;
        this._settings = null;
    }

    SyncSteamApps() {
        try {
            Gio.Subprocess.new([`${BIN_DIR}/ux581-steam-apps-sync`], Gio.SubprocessFlags.STDOUT_SILENCE);
        } catch (_e) {}
    }

    _startSteamWatch() {
        this._stopSteamWatch();
        try {
            const dir = Gio.File.new_for_path(STEAMAPPS_DIR);
            if (!dir.query_exists(null)) return;
            this._steamMonitor = dir.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._steamSig = this._steamMonitor.connect('changed', (_m, file, _other, eventType) => {
                if (eventType !== Gio.FileMonitorEvent.CREATED &&
                    eventType !== Gio.FileMonitorEvent.DELETED &&
                    eventType !== Gio.FileMonitorEvent.CHANGES_DONE_HINT &&
                    eventType !== Gio.FileMonitorEvent.MOVED_IN &&
                    eventType !== Gio.FileMonitorEvent.MOVED_OUT)
                    return;
                const name = file?.get_basename() ?? '';
                if (!name.startsWith('appmanifest_') || !name.endsWith('.acf')) return;
                if (this._steamDebounceId) GLib.Source.remove(this._steamDebounceId);
                this._steamDebounceId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
                    this._steamDebounceId = 0;
                    this.SyncSteamApps();
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (_e) {}
    }

    _stopSteamWatch() {
        if (this._steamDebounceId) {
            GLib.Source.remove(this._steamDebounceId);
            this._steamDebounceId = 0;
        }
        if (this._steamMonitor) {
            if (this._steamSig) {
                try { this._steamMonitor.disconnect(this._steamSig); } catch (_e) {}
                this._steamSig = 0;
            }
            try { this._steamMonitor.cancel(); } catch (_e) {}
            this._steamMonitor = null;
        }
    }

    _syncScreenshotRedirect() {
        if (this._settings?.get_boolean('english-screenshots-dir'))
            this._enableScreenshotRedirect();
        else
            this._disableScreenshotRedirect();
    }

    _enableScreenshotRedirect() {
        if (this._origNewForPath) return;
        const pics = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
        const ruDir = GLib.build_filenamev([pics, 'Снимки экрана']);
        const ruPrefix = `${ruDir}/`;
        const enDir = GLib.build_filenamev([pics, 'Screenshots']);
        const orig = Gio.File.new_for_path;
        this._origNewForPath = orig;
        Gio.File.new_for_path = path => {
            if (typeof path === 'string') {
                if (path === ruDir) return orig.call(Gio.File, enDir);
                if (path.startsWith(ruPrefix)) return orig.call(Gio.File, `${enDir}/${path.slice(ruPrefix.length)}`);
            }
            return orig.call(Gio.File, path);
        };
    }

    _disableScreenshotRedirect() {
        if (this._origNewForPath) {
            Gio.File.new_for_path = this._origNewForPath;
            this._origNewForPath = null;
        }
    }

    _syncA11yIcon() {
        const a11y = Main.panel.statusArea?.a11y;
        if (!a11y) return;
        const container = a11y.container ?? a11y;
        if (this._settings?.get_boolean('hide-a11y-icon')) {
            if (!this._a11ySig) {
                this._a11yActor = container;
                this._a11ySig = container.connect('notify::visible', () => {
                    if (container.visible) container.visible = false;
                });
                this._a11yDestroySig = container.connect('destroy', () => {
                    this._a11ySig = 0;
                    this._a11yDestroySig = 0;
                    this._a11yActor = null;
                });
            }
            if (container.visible) container.visible = false;
        } else {
            this._restoreA11yIcon();
        }
    }

    _restoreA11yIcon() {
        if (this._a11yActor) {
            if (this._a11yDestroySig) {
                try { this._a11yActor.disconnect(this._a11yDestroySig); } catch (_e) {}
                this._a11yDestroySig = 0;
            }
            if (this._a11ySig) {
                try { this._a11yActor.disconnect(this._a11ySig); } catch (_e) {}
                this._a11ySig = 0;
            }
            try {
                this._a11yActor.visible = true;
                const a11y = Main.panel.statusArea?.a11y;
                if (a11y && typeof a11y._syncMenuVisibility === 'function')
                    a11y._syncMenuVisibility();
            } catch (_e) {}
            this._a11yActor = null;
        }
    }

    _delay(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts?.delete(id);
            try { fn(); } catch (_e) {}
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts?.add(id);
    }

    _restoreInputNames() {
        if (this._origNames) {
            for (const [s, orig] of this._origNames) {
                try {
                    if ('_displayName' in s) {
                        s._displayName = orig;
                    } else {
                        delete s.displayName;
                        if (s.displayName !== orig)
                            Object.defineProperty(s, 'displayName', {
                                value: orig, writable: true, enumerable: true, configurable: true,
                            });
                    }
                } catch (_e) {}
            }
            this._origNames.clear();
        }
        if (this._origMenuNames) {
            for (const [label, entry] of this._origMenuNames) {
                try { label.disconnect(entry.destroyId); } catch (_e) {}
                try { label.text = entry.orig; } catch (_e) {}
            }
            this._origMenuNames.clear();
        }
    }

    _syncInputNames() {
        if (!this._settings?.get_boolean('clean-layout-names')) {
            this._restoreInputNames();
            return;
        }
        try {
            const sources = Object.values(this._ism?.inputSources ?? {});
            if (sources.length > 0) {
                const liveSources = new Set(sources);
                for (const s of [...this._origNames.keys()]) {
                    if (!liveSources.has(s)) this._origNames.delete(s);
                }
            }
            for (const s of sources) {
                if (!s) continue;
                const cur = s._displayName ?? s.displayName;
                if (typeof cur === 'string' && /\s*\([^)]*\)$/.test(cur)) {
                    if (!this._origNames.has(s)) this._origNames.set(s, cur);
                    const clean = cur.replace(/\s*\([^)]*\)$/, '');
                    if ('_displayName' in s) s._displayName = clean;
                    else Object.defineProperty(s, 'displayName', {
                        value: clean, writable: true, enumerable: true, configurable: true,
                    });
                }
            }
            const kbd = Main.panel.statusArea?.keyboard;
            for (const item of Object.values(kbd?._menuItems ?? {})) {
                const lbl = item?.label;
                const t = lbl?.text;
                if (typeof t === 'string' && /\s*\([^)]*\)$/.test(t)) {
                    if (!this._origMenuNames.has(lbl)) {
                        const destroyId = lbl.connect('destroy', () => {
                            this._origMenuNames?.delete(lbl);
                        });
                        this._origMenuNames.set(lbl, {orig: t, destroyId});
                    }
                    lbl.text = t.replace(/\s*\([^)]*\)$/, '');
                }
            }
        } catch (_e) {}
    }

    _classifyTile(actor) {
        if (!actor || typeof actor.has_style_class_name !== 'function')
            return null;
        const clsName = actor.constructor?.name ?? '';
        const isToggle =
            actor.has_style_class_name('quick-toggle') ||
            actor.has_style_class_name('quick-menu-toggle') ||
            clsName.includes('Toggle');
        if (!isToggle) return null;

        const key = `${clsName} ${actor.title ?? ''} ${actor.subtitle ?? ''} ${actor.iconName ?? actor.icon_name ?? ''}`.toLowerCase();
        const s = this._settings;

        if (key.includes('wireless') || key.includes('wifi') || key.includes('wi-fi'))
            return s.get_boolean('qs-show-wifi') ? {action: 'order', rank: 1} : {action: 'hide'};
        if (key.includes('bluetooth'))
            return s.get_boolean('qs-show-bluetooth') ? {action: 'order', rank: 2} : {action: 'hide'};
        if (key.includes('kbd') || key.includes('keyboard') || key.includes('клавиатур'))
            return s.get_boolean('qs-show-keyboard') ? {action: 'order', rank: 3} : {action: 'hide'};
        if (key.includes('powerprofile') || key.includes('power-profile') || key.includes('питани'))
            return s.get_boolean('qs-show-power') ? {action: 'order', rank: 4} : {action: 'hide'};
        if (key.includes('dark') || key.includes('тёмн'))
            return s.get_boolean('qs-show-dark-style') ? {action: 'order', rank: 5} : {action: 'hide'};
        if (key.includes('night') || key.includes('ночн'))
            return s.get_boolean('qs-show-night-light') ? {action: 'order', rank: 6} : {action: 'hide'};
        if (key.includes('rfkill') || key.includes('airplane') || key.includes('полёт'))
            return s.get_boolean('qs-show-airplane') ? {action: 'order', rank: 7} : {action: 'hide'};
        if (key.includes('dnd') || key.includes('donotdisturb') || key.includes('не беспокоить'))
            return s.get_boolean('qs-show-dnd') ? {action: 'order', rank: 8} : {action: 'hide'};

        return s.get_boolean('qs-show-others') ? {action: 'order', rank: 50} : {action: 'hide'};
    }

    _lockHidden(actor) {
        if (!this._hiddenSigs.has(actor)) {
            const wasVisible = actor.visible;
            const sid = actor.connect('notify::visible', () => {
                if (actor.visible) actor.visible = false;
            });
            const destroyId = actor.connect('destroy', () => {
                this._hiddenSigs?.delete(actor);
            });
            this._hiddenSigs.set(actor, {sid, destroyId, wasVisible});
        }
        if (actor.visible) actor.visible = false;
    }

    _unlockHidden(actor) {
        const entry = this._hiddenSigs.get(actor);
        if (entry) {
            this._hiddenSigs.delete(actor);
            try { actor.disconnect(entry.destroyId); } catch (_e) {}
            try { actor.disconnect(entry.sid); } catch (_e) {}
            try {
                actor.visible = entry.wasVisible;
                if (typeof actor._sync === 'function') actor._sync();
            } catch (_e) {}
        }
    }

    _unlockAllHidden() {
        if (!this._hiddenSigs) return;
        for (const [c, entry] of this._hiddenSigs) {
            try { c.disconnect(entry.destroyId); } catch (_e) {}
            try { c.disconnect(entry.sid); } catch (_e) {}
            try {
                c.visible = entry.wasVisible;
                if (typeof c._sync === 'function') c._sync();
            } catch (_e) {}
        }
        this._hiddenSigs.clear();
    }

    _hookQuickSettings() {
        try {
            const qs = Main.panel.statusArea?.quickSettings;
            const menu = qs?.menu;
            const grid = menu?._grid;
            if (!menu || !grid) return;
            this._qsSigs.push([menu, menu.connect('open-state-changed', (_m, open) => {
                if (open) this._arrangeQuickSettings();
            })]);
            const gridSig = grid.connect('child-added', () => {
                if (this._qsArrangeTimerId) GLib.Source.remove(this._qsArrangeTimerId);
                this._qsArrangeTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
                    this._qsArrangeTimerId = 0;
                    this._arrangeQuickSettings();
                    return GLib.SOURCE_REMOVE;
                });
            });
            this._qsSigs.push([grid, gridSig]);
            this._qsGrid = grid;
            this._qsGridDestroySig = grid.connect('destroy', () => {
                this._qsSigs = this._qsSigs.filter(([obj]) => obj !== grid);
                this._qsGrid = null;
                this._qsGridDestroySig = 0;
            });
            this._delay(250, () => this._arrangeQuickSettings());
        } catch (_e) {}
    }

    _arrangeQuickSettings() {
        if (this._qsBusy || !this._settings) return;
        this._qsBusy = true;
        try {
            if (!this._settings.get_boolean('qs-filter-enabled')) {
                this._unlockAllHidden();
                return;
            }
            const grid = Main.panel.statusArea?.quickSettings?.menu?._grid;
            if (!grid) return;
            const children = grid.get_children();
            const toggles = [];
            let anchor = null;

            for (const c of children) {
                const info = this._classifyTile(c);
                if (!info) continue;
                if (!anchor) {
                    const idx = children.indexOf(c);
                    anchor = idx > 0 ? children[idx - 1] : null;
                }
                if (info.action === 'hide') {
                    this._lockHidden(c);
                } else {
                    this._unlockHidden(c);
                    toggles.push({actor: c, rank: info.rank});
                }
            }

            toggles.sort((a, b) => a.rank - b.rank);
            let prev = anchor;
            for (const {actor} of toggles) {
                try {
                    if (prev) grid.set_child_above_sibling(actor, prev);
                    else grid.set_child_below_sibling(actor, null);
                    prev = actor;
                } catch (_e) {}
            }
        } catch (_e) {
        } finally {
            this._qsBusy = false;
        }
    }
}
