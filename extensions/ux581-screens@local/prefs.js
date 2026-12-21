import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (ok) return new TextDecoder('utf-8').decode(bytes).trim();
    } catch (_e) {}
    return '';
}

function readScreenPadBrightnessPct() {
    const cur = Number(readText('/sys/class/backlight/asus_screenpad/brightness'));
    const max = Number(readText('/sys/class/backlight/asus_screenpad/max_brightness'));
    if (Number.isFinite(cur) && Number.isFinite(max) && max > 0)
        return `${Math.round((cur / max) * 100)}% (${cur}/${max})`;
    return 'нет данных';
}

function runAsync(argv, cancellable, cb) {
    try {
        const p = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        p.communicate_utf8_async(null, cancellable, (proc, res) => {
            if (cancellable?.is_cancelled()) return;
            try {
                const [, out] = proc.communicate_utf8_finish(res);
                cb((out ?? '').trim());
            } catch (_e) {
                if (!cancellable?.is_cancelled()) cb('');
            }
        });
    } catch (_e) {
        if (!cancellable?.is_cancelled()) cb('');
    }
}

function parseActiveMonitors(gdctlOut) {
    const idx = gdctlOut.indexOf('Logical monitors:');
    if (idx !== -1) {
        const logical = gdctlOut.slice(idx);
        return {
            edp: /\beDP-1\b/.test(logical),
            dp2: /\bDP-2\b/.test(logical),
        };
    }
    return {
        edp: /Monitor eDP-1\b[\s\S]*?Current mode/.test(gdctlOut),
        dp2: /Monitor DP-2\b[\s\S]*?Current mode/.test(gdctlOut),
    };
}

export default class Ux581ScreensPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({
            title: 'Экраны',
            icon_name: 'video-display-symbolic',
        });

        const toast = msg => window.add_toast(new Adw.Toast({title: msg, timeout: 3}));

        // 1. Live state
        const grpState = new Adw.PreferencesGroup({title: 'Текущее состояние экранов'});
        const btnRefresh = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Обновить состояние экранов',
        });
        grpState.set_header_suffix(btnRefresh);

        const rowMonitors = new Adw.ActionRow({title: 'Активные дисплеи', subtitle: 'Чтение…'});
        const rowSpBr = new Adw.ActionRow({title: 'Подсветка ScreenPad Plus', subtitle: 'Чтение…'});
        grpState.add(rowMonitors);
        grpState.add(rowSpBr);
        page.add(grpState);

        let closed = false;
        const cancellable = new Gio.Cancellable();

        const refresh = () => {
            if (closed) return;
            rowSpBr.subtitle = readScreenPadBrightnessPct();
            runAsync(['gdctl', 'show'], cancellable, out => {
                if (closed) return;
                const {edp, dp2} = parseActiveMonitors(out);
                if (edp && dp2) rowMonitors.subtitle = 'Оба экрана активны (4K OLED eDP-1 + ScreenPad Plus DP-2)';
                else if (edp) rowMonitors.subtitle = 'Только основной 4K OLED (eDP-1)';
                else if (dp2) rowMonitors.subtitle = 'Только ScreenPad Plus (DP-2)';
                else rowMonitors.subtitle = 'Не удалось определить режим через gdctl';
            });
        };
        btnRefresh.connect('clicked', refresh);

        // 2. Settings
        const grp = new Adw.PreferencesGroup({
            title: 'ScreenPad Plus и 4K OLED',
            description: 'Управление аппаратными кнопками смены экранов, обменом окнами и яркостью OLED.',
        });

        const swOled = new Adw.SwitchRow({
            title: 'Автофикс яркости 4K OLED',
            subtitle: 'Восстанавливает подсветку после сна, разблокировки и выхода из PowerSaveMode',
        });
        settings.bind('auto-fix-oled', swOled, 'active', Gio.SettingsBindFlags.DEFAULT);
        grp.add(swOled);

        const brRow = Adw.SpinRow.new_with_range(10, 100, 5);
        brRow.title = 'Яркость ScreenPad Plus при включении (%)';
        settings.bind('screenpad-brightness', brRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        grp.add(brRow);

        const swNtf = new Adw.SwitchRow({
            title: 'Уведомления при смене экрана и Swap',
            subtitle: 'Компактный OSD со звуком Yaru при переключении экранов и обмене окнами',
        });
        settings.bind('show-notifications', swNtf, 'active', Gio.SettingsBindFlags.DEFAULT);
        grp.add(swNtf);

        page.add(grp);

        // 3. Actions
        const grpAct = new Adw.PreferencesGroup({title: 'Быстрые действия'});
        const pendingTimers = new Set();
        window.connect('close-request', () => {
            closed = true;
            cancellable.cancel();
            for (const tid of pendingTimers) GLib.Source.remove(tid);
            pendingTimers.clear();
            return false;
        });

        const rowCycle = new Adw.ActionRow({title: 'Переключить режим экранов'});
        const btnCycle = new Gtk.Button({label: 'Переключить', valign: Gtk.Align.CENTER});
        btnCycle.connect('clicked', () => {
            Gio.DBus.session.call('org.gnome.Shell', '/org/ux581/Screens', 'org.ux581.Screens',
                'CycleScreens', null, null, Gio.DBusCallFlags.NONE, -1, null, null);
            const tid = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1300, () => {
                pendingTimers.delete(tid);
                refresh();
                return GLib.SOURCE_REMOVE;
            });
            pendingTimers.add(tid);
        });
        rowCycle.add_suffix(btnCycle);
        grpAct.add(rowCycle);

        const rowSwap = new Adw.ActionRow({title: 'Поменять окна между экранами'});
        const btnSwap = new Gtk.Button({label: 'Swap', valign: Gtk.Align.CENTER});
        btnSwap.connect('clicked', () => {
            Gio.DBus.session.call('org.gnome.Shell', '/org/ux581/Screens', 'org.ux581.Screens',
                'SwapAndNotify', null, null, Gio.DBusCallFlags.NONE, -1, null, null);
        });
        rowSwap.add_suffix(btnSwap);
        grpAct.add(rowSwap);

        const rowFix = new Adw.ActionRow({
            title: 'Восстановить яркость 4K OLED сейчас',
            subtitle: 'Ручной запуск ux581-fix-brightness.sh, если яркость сбросилась',
        });
        const btnFix = new Gtk.Button({label: 'Починить OLED', valign: Gtk.Align.CENTER});
        btnFix.connect('clicked', () => {
            Gio.DBus.session.call('org.gnome.Shell', '/org/ux581/Screens', 'org.ux581.Screens',
                'FixBrightness', null, null, Gio.DBusCallFlags.NONE, -1, null, null);
            toast('Запущен фикс яркости 4K OLED');
        });
        rowFix.add_suffix(btnFix);
        grpAct.add(rowFix);

        page.add(grpAct);
        refresh();
        window.add(page);
    }
}
