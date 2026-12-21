import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const HOME = GLib.get_home_dir();
const BIN_DIR = GLib.build_filenamev([HOME, '.local', 'bin']);
const ICON_DIR = GLib.build_filenamev([HOME, '.local', 'share', 'icons', 'ux581']);
const PPD_BUS = 'org.freedesktop.UPower.PowerProfiles';
const PPD_PATH = '/org/freedesktop/UPower/PowerProfiles';

const CPU_IFACE = `<node>
  <interface name="org.ux581.Cpu">
    <method name="CyclePowerProfile"/>
  </interface>
</node>`;

export default class Ux581CpuExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._sysSubs = [];
        this._settingsSigs = [];
        this._activeProfile = null;
        this._pendingProfile = null;
        this._lastPwm = null;
        this._qsToggle = null;
        this._qsOrigClickedId = 0;
        this._qsClickedId = 0;
        this._qsDestroySig = 0;
        this._qsInitId = 0;
        this._notifyId = 0;
        this._notifySeq = 0;
        this._notifyCloseTimer = 0;

        this._dbus = Gio.DBusExportedObject.wrapJSObject(CPU_IFACE, this);
        this._dbus.export(Gio.DBus.session, '/org/ux581/Cpu');

        this._watchPowerProfiles();
        this._watchSleepResume();
        this._syncPowerFansNow();
        this._hookPowerTile();

        this._settingsSigs.push(this._settings.connect('changed::sync-fans-with-profile', () => {
            if (this._settings.get_boolean('sync-fans-with-profile')) {
                this._lastPwm = null;
                this._syncPowerFansNow();
            }
        }));
    }

    disable() {
        if (this._qsInitId) {
            GLib.Source.remove(this._qsInitId);
            this._qsInitId = 0;
        }
        if (this._notifyCloseTimer) {
            GLib.Source.remove(this._notifyCloseTimer);
            this._notifyCloseTimer = 0;
        }
        if (this._notifyId) {
            const nid = this._notifyId;
            this._notifyId = 0;
            try {
                Gio.DBus.session.call(
                    'org.freedesktop.Notifications',
                    '/org/freedesktop/Notifications',
                    'org.freedesktop.Notifications',
                    'CloseNotification',
                    new GLib.Variant('(u)', [nid]),
                    null, Gio.DBusCallFlags.NONE, 1000, null, null
                );
            } catch (_e) {}
        }
        this._notifySeq = 0;
        if (this._qsToggle) {
            if (this._qsDestroySig) {
                try { this._qsToggle.disconnect(this._qsDestroySig); } catch (_e) {}
                this._qsDestroySig = 0;
            }
            if (this._qsClickedId) {
                try { this._qsToggle.disconnect(this._qsClickedId); } catch (_e) {}
                this._qsClickedId = 0;
            }
            if (this._qsOrigClickedId > 0) {
                try { GObject.signal_handler_unblock(this._qsToggle, this._qsOrigClickedId); } catch (_e) {}
                this._qsOrigClickedId = 0;
            }
            this._qsToggle = null;
        }
        for (const id of this._settingsSigs) {
            try { this._settings.disconnect(id); } catch (_e) {}
        }
        this._settingsSigs = [];
        for (const id of this._sysSubs) {
            try { Gio.DBus.system.signal_unsubscribe(id); } catch (_e) {}
        }
        this._sysSubs = [];
        this._dbus?.unexport();
        this._dbus = null;
        this._settings = null;
        this._activeProfile = null;
        this._pendingProfile = null;
        this._lastPwm = null;
    }

    _findPowerToggle() {
        const qs = Main.panel.statusArea?.quickSettings;
        if (!qs) return null;
        const direct = qs._powerProfiles?.quickSettingsItems?.[0];
        if (direct) return direct;
        const children = qs.menu?._grid?.get_children?.() ?? [];
        for (const c of children) {
            const cls = c?.constructor?.name ?? '';
            if (cls.includes('PowerProfilesToggle') || (c?._profileItems instanceof Map && c?._proxy))
                return c;
        }
        return null;
    }

    _hookPowerTile(attempt = 0) {
        if (!this._settings || this._qsToggle) return;
        const toggle = this._findPowerToggle();
        if (!toggle) {
            if (attempt < 20) {
                this._qsInitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                    this._qsInitId = 0;
                    this._hookPowerTile(attempt + 1);
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }
        this._qsToggle = toggle;
        try {
            const origId = GObject.signal_handler_find(toggle, {signalId: 'clicked'});
            if (origId > 0) {
                GObject.signal_handler_block(toggle, origId);
                this._qsOrigClickedId = origId;
            }
        } catch (_e) {}
        this._qsClickedId = toggle.connect('clicked', () => {
            this.CyclePowerProfile();
        });
        this._qsDestroySig = toggle.connect('destroy', () => {
            this._qsToggle = null;
            this._qsOrigClickedId = 0;
            this._qsClickedId = 0;
            this._qsDestroySig = 0;
        });
    }

    _spawn(argv) {
        try { Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE); } catch (_e) {}
    }

    _writeSysfs(path, text) {
        try {
            const file = Gio.File.new_for_path(path);
            const iostream = file.open_readwrite(null);
            const out = iostream.get_output_stream();
            out.write_all(new TextEncoder().encode(text), null);
            out.flush(null);
            iostream.close(null);
            return true;
        } catch (_e) {
            return false;
        }
    }

    CyclePowerProfile() {
        const cur = this._pendingProfile || this._activeProfile || 'balanced';
        let next;
        if (cur === 'power-saver') next = 'balanced';
        else if (cur === 'balanced') next = 'performance';
        else next = 'power-saver';

        this._pendingProfile = next;
        Gio.DBus.system.call(
            PPD_BUS, PPD_PATH, 'org.freedesktop.DBus.Properties', 'Set',
            new GLib.Variant('(ssv)', [PPD_BUS, 'ActiveProfile', new GLib.Variant('s', next)]),
            null, Gio.DBusCallFlags.NONE, 2000, null,
            (conn, res) => {
                if (this._pendingProfile === next)
                    this._pendingProfile = null;
                try {
                    conn.call_finish(res);
                } catch (_e) {
                    if (this._settings)
                        this._spawn([`${BIN_DIR}/ux581-fan-toggle.sh`]);
                    return;
                }
                if (!this._settings) return;
                this._activeProfile = next;
                this._applyPwmForProfile(next, false);
                this._showProfileNotification(next);
            }
        );
    }

    _showProfileNotification(profile) {
        const meta = profile === 'power-saver'
            ? ['Энергосбережение', 'mode-silent']
            : profile === 'performance'
                ? ['Производительность', 'mode-turbo']
                : ['Баланс', 'mode-balanced'];
        this._notifySeq++;
        const seq = this._notifySeq;
        if (this._notifyCloseTimer) {
            GLib.Source.remove(this._notifyCloseTimer);
            this._notifyCloseTimer = 0;
        }
        const hints = {
            'image-path': new GLib.Variant('s', `${ICON_DIR}/${meta[1]}.svg`),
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
                'UX581GV', this._notifyId, '',
                'Режим питания', meta[0], [], hints, 1400,
            ]),
            null, Gio.DBusCallFlags.NONE, 2000, null,
            (conn, res) => {
                try {
                    const [id] = conn.call_finish(res).deepUnpack();
                    if (!id || !this._settings || this._notifySeq !== seq) return;
                    this._notifyId = id;
                    this._notifyCloseTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2300, () => {
                        this._notifyCloseTimer = 0;
                        if (this._notifySeq !== seq) return GLib.SOURCE_REMOVE;
                        this._notifyId = 0;
                        Gio.DBus.session.call(
                            'org.freedesktop.Notifications',
                            '/org/freedesktop/Notifications',
                            'org.freedesktop.Notifications',
                            'CloseNotification',
                            new GLib.Variant('(u)', [id]),
                            null, Gio.DBusCallFlags.NONE, 1000, null, null
                        );
                        return GLib.SOURCE_REMOVE;
                    });
                } catch (_e) {}
            }
        );
    }

    _applyPwmForProfile(profile, force = false) {
        if (!this._settings?.get_boolean('sync-fans-with-profile')) return;
        const pwm = profile === 'performance' ? '0' : '2';
        if (!force && this._lastPwm === pwm) return;
        this._lastPwm = pwm;
        try {
            const dir = Gio.File.new_for_path('/sys/devices/platform/asus-nb-wmi/hwmon');
            if (!dir.query_exists(null)) return;
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            try {
                let info;
                while ((info = en.next_file(null)) !== null) {
                    const sub = dir.get_child(info.get_name());
                    const sen = sub.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
                    try {
                        let fi;
                        while ((fi = sen.next_file(null)) !== null) {
                            const name = fi.get_name();
                            if (name === 'pwm1_enable')
                                this._writeSysfs(sub.get_child(name).get_path(), `${pwm}\n`);
                        }
                    } finally {
                        try { sen.close(null); } catch (_e) {}
                    }
                }
            } finally {
                try { en.close(null); } catch (_e) {}
            }
        } catch (_e) {}
        this._spawn(['sudo', '-n', '/usr/local/bin/ux581-gpu-fan', pwm]);
    }

    _syncPowerFansNow() {
        try {
            Gio.DBus.system.call(
                PPD_BUS, PPD_PATH, 'org.freedesktop.DBus.Properties', 'Get',
                new GLib.Variant('(ss)', [PPD_BUS, 'ActiveProfile']),
                new GLib.VariantType('(v)'),
                Gio.DBusCallFlags.NONE, 2000, null,
                (conn, res) => {
                    if (!this._settings) return;
                    try {
                        const ret = conn.call_finish(res);
                        const [val] = ret.deepUnpack();
                        const prof = String(val && typeof val.deepUnpack === 'function' ? val.deepUnpack() : val);
                        if (prof) {
                            this._activeProfile = prof;
                            this._applyPwmForProfile(prof);
                        }
                    } catch (_e) {}
                }
            );
        } catch (_e) {}
    }

    _watchSleepResume() {
        this._sysSubs.push(Gio.DBus.system.signal_subscribe(
            null, 'org.freedesktop.login1.Manager', 'PrepareForSleep',
            '/org/freedesktop/login1', null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                try {
                    const [sleeping] = params.deepUnpack();
                    if (!sleeping) {
                        this._lastPwm = null;
                        this._syncPowerFansNow();
                    }
                } catch (_e) {}
            }
        ));
    }

    _watchPowerProfiles() {
        this._sysSubs.push(Gio.DBus.system.signal_subscribe(
            null, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
            PPD_PATH, null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                try {
                    const [ifc, changed] = params.deepUnpack();
                    if (ifc === PPD_BUS && 'ActiveProfile' in changed) {
                        const raw = changed.ActiveProfile;
                        const prof = String(raw && typeof raw.deepUnpack === 'function' ? raw.deepUnpack() : raw);
                        if (prof && this._settings) {
                            const changedExternally = prof !== this._activeProfile;
                            this._activeProfile = prof;
                            this._applyPwmForProfile(prof, changedExternally);
                        }
                    }
                } catch (_e) {}
            }
        ));
    }
}
