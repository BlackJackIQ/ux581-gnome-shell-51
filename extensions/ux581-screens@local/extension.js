import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const BIN_DIR = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin']);
const ICON_DIR = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'share', 'icons', 'ux581']);

const SWAP_IFACE = `<node>
  <interface name="org.ux581.Swap">
    <method name="SwapScreens">
      <arg type="s" direction="out" name="result"/>
    </method>
  </interface>
</node>`;

const SCREENS_IFACE = `<node>
  <interface name="org.ux581.Screens">
    <method name="CycleScreens"/>
    <method name="FixBrightness"/>
    <method name="SwapAndNotify">
      <arg type="s" direction="out" name="result"/>
    </method>
  </interface>
</node>`;

export default class Ux581ScreensExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._timeouts = new Set();
        this._sessionSubs = [];
        this._sysSubs = [];
        this._lastPsm = null;
        this._lastBfixMs = 0;
        this._swapFlip = 0;
        this._cycling = false;
        this._unredirectDisabled = false;
        this._monSig = 0;
        this._notifyIds = new Map();
        this._notifySeq = new Map();

        this._swapDbus = Gio.DBusExportedObject.wrapJSObject(SWAP_IFACE, this);
        this._swapDbus.export(Gio.DBus.session, '/org/ux581/Swap');

        this._screensDbus = Gio.DBusExportedObject.wrapJSObject(SCREENS_IFACE, this);
        this._screensDbus.export(Gio.DBus.session, '/org/ux581/Screens');

        this._monSig = Main.layoutManager.connect('monitors-changed', () => {
            this._syncMultiMonitorUnredirect();
        });
        this._syncMultiMonitorUnredirect();

        this._watchOledEvents();
        if (this._settings.get_boolean('auto-fix-oled'))
            this._scheduleBrightnessFix(600);
    }

    disable() {
        if (this._monSig) {
            try { Main.layoutManager.disconnect(this._monSig); } catch (_e) {}
            this._monSig = 0;
        }
        this._enableUnredirect();
        this._cycling = false;
        if (this._timeouts) {
            for (const id of this._timeouts) GLib.Source.remove(id);
            this._timeouts.clear();
            this._timeouts = null;
        }
        for (const id of this._sessionSubs) {
            try { Gio.DBus.session.signal_unsubscribe(id); } catch (_e) {}
        }
        this._sessionSubs = [];
        for (const id of this._sysSubs) {
            try { Gio.DBus.system.signal_unsubscribe(id); } catch (_e) {}
        }
        this._sysSubs = [];
        this._swapDbus?.unexport();
        this._swapDbus = null;
        this._screensDbus?.unexport();
        this._screensDbus = null;
        this._notifyIds?.clear();
        this._notifyIds = null;
        this._notifySeq?.clear();
        this._notifySeq = null;
        this._settings = null;
    }

    _delay(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts?.delete(id);
            try { fn(); } catch (_e) {}
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts?.add(id);
    }

    _spawn(argv) {
        try { Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE); } catch (_e) {}
    }

    _notify(key, title, body, iconName) {
        if (!this._settings?.get_boolean('show-notifications')) return;
        const replaceId = this._notifyIds?.get(key) ?? 0;
        const seq = (this._notifySeq?.get(key) ?? 0) + 1;
        this._notifySeq?.set(key, seq);
        const hints = {
            'image-path': new GLib.Variant('s', `${ICON_DIR}/${iconName}.svg`),
            'transient': new GLib.Variant('b', true),
            'sound-name': new GLib.Variant('s', 'message-new-instant'),
            'urgency': new GLib.Variant('y', 1),
        };
        Gio.DBus.session.call(
            'org.freedesktop.Notifications',
            '/org/freedesktop/Notifications',
            'org.freedesktop.Notifications',
            'Notify',
            new GLib.Variant('(susssasa{sv}i)', [
                'UX581GV', replaceId, '',
                title, body, [], hints, 1400,
            ]),
            null, Gio.DBusCallFlags.NONE, 2000, null,
            (conn, res) => {
                try {
                    const [id] = conn.call_finish(res).deepUnpack();
                    if (!id || !this._notifyIds) return;
                    if (this._notifySeq?.get(key) !== seq) {
                        Gio.DBus.session.call(
                            'org.freedesktop.Notifications',
                            '/org/freedesktop/Notifications',
                            'org.freedesktop.Notifications',
                            'CloseNotification',
                            new GLib.Variant('(u)', [id]),
                            null, Gio.DBusCallFlags.NONE, 1000, null, null
                        );
                        return;
                    }
                    this._notifyIds.set(key, id);
                    this._delay(2300, () => {
                        if (this._notifySeq?.get(key) !== seq) return;
                        this._notifyIds?.delete(key);
                        Gio.DBus.session.call(
                            'org.freedesktop.Notifications',
                            '/org/freedesktop/Notifications',
                            'org.freedesktop.Notifications',
                            'CloseNotification',
                            new GLib.Variant('(u)', [id]),
                            null, Gio.DBusCallFlags.NONE, 1000, null, null
                        );
                    });
                } catch (_e) {}
            }
        );
    }

    _scheduleBrightnessFix(delayMs) {
        if (!this._settings?.get_boolean('auto-fix-oled')) return;
        const now = Math.floor(GLib.get_monotonic_time() / 1000);
        if (now - this._lastBfixMs < 1500) return;
        this._lastBfixMs = now;
        this._delay(delayMs, () => this._spawn([`${BIN_DIR}/ux581-fix-brightness.sh`]));
    }

    _watchOledEvents() {
        this._sessionSubs.push(Gio.DBus.session.signal_subscribe(
            null, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
            '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig',
            Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                try {
                    const [, changed] = params.deepUnpack();
                    if ('PowerSaveMode' in changed) {
                        const raw = changed.PowerSaveMode;
                        const psm = Number(raw && typeof raw.deepUnpack === 'function' ? raw.deepUnpack() : raw);
                        const prev = this._lastPsm;
                        this._lastPsm = psm;
                        if (psm === 0 && (prev === null || prev !== 0))
                            this._scheduleBrightnessFix(400);
                    }
                } catch (_e) {}
            }
        ));

        this._sessionSubs.push(Gio.DBus.session.signal_subscribe(
            null, 'org.gnome.ScreenSaver', 'ActiveChanged',
            '/org/gnome/ScreenSaver', null,
            Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                try {
                    const [active] = params.deepUnpack();
                    if (!active) this._scheduleBrightnessFix(400);
                } catch (_e) {}
            }
        ));

        this._sysSubs.push(Gio.DBus.system.signal_subscribe(
            null, 'org.freedesktop.login1.Manager', 'PrepareForSleep',
            '/org/freedesktop/login1', null,
            Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                try {
                    const [sleeping] = params.deepUnpack();
                    if (!sleeping) this._scheduleBrightnessFix(800);
                } catch (_e) {}
            }
        ));
    }

    _disableUnredirect() {
        if (this._unredirectDisabled) return;
        try {
            if (global.compositor && typeof global.compositor.disable_unredirect === 'function') {
                global.compositor.disable_unredirect();
                this._unredirectDisabled = true;
            }
        } catch (_e) {}
    }

    _enableUnredirect() {
        if (!this._unredirectDisabled) return;
        this._unredirectDisabled = false;
        try {
            if (global.compositor && typeof global.compositor.enable_unredirect === 'function')
                global.compositor.enable_unredirect();
        } catch (_e) {}
    }

    _syncMultiMonitorUnredirect() {
        if (!this._settings) return;
        const n = global.display.get_n_monitors();
        if (n >= 2) {
            this._disableUnredirect();
            try { global.stage.queue_redraw(); } catch (_e) {}
        } else if (!this._cycling) {
            this._enableUnredirect();
        }
    }

    FixBrightness() {
        this._spawn([`${BIN_DIR}/ux581-fix-brightness.sh`]);
    }

    CycleScreens() {
        if (this._cycling) return;
        this._cycling = true;

        const br = this._settings ? String(this._settings.get_int('screenpad-brightness')) : '70';
        const ntf = this._settings?.get_boolean('show-notifications') ? '1' : '0';

        // Снимаем только Direct Scanout (unredirect), НЕ трогая fullscreen-окна
        this._disableUnredirect();
        try { global.stage.queue_redraw(); } catch (_e) {}

        this._delay(80, () => {
            if (!this._settings) return;
            let proc = null;
            try {
                proc = Gio.Subprocess.new(
                    ['env', `UX581_SCREENPAD_BRIGHTNESS=${br}`, `UX581_NOTIFY=${ntf}`, `${BIN_DIR}/ux581-screen-cycle.sh`],
                    Gio.SubprocessFlags.NONE
                );
            } catch (_e) {
                this._cycling = false;
                this._syncMultiMonitorUnredirect();
                return;
            }
            proc.wait_async(null, (p, res) => {
                try { p.wait_finish(res); } catch (_e) {}
                if (!this._settings) return;
                this._delay(200, () => {
                    this._cycling = false;
                    this._syncMultiMonitorUnredirect();
                    try { global.stage.queue_redraw(); } catch (_e) {}
                });
            });
        });
    }

    SwapAndNotify() {
        const res = this.SwapScreens();
        if (res === 'single-monitor') {
            this._notify('win-swap', 'Экраны', 'Включён только один экран', 'scr-top');
        } else if (res.startsWith('swapped:')) {
            this._swapFlip = this._swapFlip ? 0 : 1;
            this._notify('win-swap', 'Экраны', 'Окна поменяны местами', `swap-${this._swapFlip}`);
        }
        return res;
    }

    SwapScreens() {
        if (Main.sessionMode.isLocked)
            return 'locked';
        if (global.display.get_n_monitors() < 2)
            return 'single-monitor';

        const ws = global.workspace_manager.get_active_workspace();
        const wins = ws.list_windows().filter(w =>
            w && !w.is_skip_taskbar() && w.get_window_type() === Meta.WindowType.NORMAL
        );

        const plan = [];
        for (const w of wins) {
            const src = w.get_monitor();
            if (src === 0 || src === 1) plan.push({w, src, dst: src === 0 ? 1 : 0});
        }

        for (const {w, src, dst} of plan) {
            try {
                const dstArea = ws.get_work_area_for_monitor(dst);
                const srcArea = ws.get_work_area_for_monitor(src);
                const wasFull = w.is_fullscreen();
                const wasMax = typeof w.is_maximized === 'function' ? w.is_maximized() : false;
                const wasFlags = typeof w.get_maximize_flags === 'function' ? w.get_maximize_flags() : 0;

                if (wasFull) w.unmake_fullscreen();
                if (wasMax || wasFlags) {
                    if (w.unmaximize.length === 0) w.unmaximize();
                    else w.unmaximize(Meta.MaximizeFlags.BOTH);
                }
                if ('tiledRect' in w) w.tiledRect = null;

                const isAlive = win => {
                    try {
                        return global.display.list_all_windows().includes(win);
                    } catch (_e) {
                        return false;
                    }
                };
                const place = () => {
                    if (!isAlive(w)) return;
                    const r = w.get_frame_rect();
                    const nw = Math.min(r.width, dstArea.width);
                    const nh = Math.min(r.height, dstArea.height);
                    const rx = Math.max(0, r.x - srcArea.x);
                    const ry = Math.max(0, r.y - srcArea.y);
                    const nx = dstArea.x + Math.min(rx, Math.max(0, dstArea.width - nw));
                    const ny = dstArea.y + Math.min(ry, Math.max(0, dstArea.height - nh));

                    w.move_to_monitor(dst);
                    w.move_resize_frame(false, nx, ny, nw, nh);
                };
                // Wayland-клиент подтверждает выход из maximize/fullscreen не сразу: до этого
                // get_frame_rect() отдаёт размер во весь экран и он стал бы «обычным»
                if (wasFull || wasMax || wasFlags) this._delay(150, place);
                else place();

                if (wasFull) {
                    this._delay(300, () => {
                        if (!isAlive(w)) return;
                        w.move_to_monitor(dst);
                        w.make_fullscreen();
                    });
                } else if (wasMax) {
                    this._delay(300, () => {
                        if (!isAlive(w)) return;
                        w.move_to_monitor(dst);
                        if (w.maximize.length === 0) w.maximize();
                        else w.maximize(Meta.MaximizeFlags.BOTH);
                    });
                } else if (wasFlags && typeof w.set_maximize_flags === 'function') {
                    this._delay(300, () => {
                        if (!isAlive(w)) return;
                        w.move_to_monitor(dst);
                        w.set_maximize_flags(wasFlags);
                    });
                }
            } catch (_e) {}
        }
        return `swapped:${plan.length}`;
    }
}
