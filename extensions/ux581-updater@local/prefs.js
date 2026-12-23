import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const LOG_PATH = GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'ux581-updater.log']);

const MODES = [
    {id: 'auto', label: 'Устанавливать автоматически'},
    {id: 'check', label: 'Только проверять'},
];

function logSummaryText() {
    try {
        const f = Gio.File.new_for_path(LOG_PATH);
        if (!f.query_exists(null)) return 'Лог пока не создан';
        const info = f.query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
        const dt = info.get_modification_date_time();
        const stamp = dt ? dt.to_local().format('%d.%m.%Y %H:%M') : '';
        return stamp ? `Последний запуск: ${stamp} · ${LOG_PATH}` : LOG_PATH;
    } catch (_e) {
        return LOG_PATH;
    }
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

export default class Ux581UpdaterPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({
            title: 'Автообновление',
            icon_name: 'software-update-available-symbolic',
        });

        const grpMain = new Adw.PreferencesGroup({
            title: 'Поведение после входа в GNOME',
            description: 'Обновляет pacman, AUR, -O3/BOLT, русификатор Arknights и проверяет ядро/NVIDIA/Proton в фоне с отчётом в шторке.',
        });

        const swLogin = new Adw.SwitchRow({
            title: 'Запускать после входа в GNOME',
            subtitle: 'Выполняется один раз за сессию после заданной задержки',
        });
        settings.bind('auto-run-on-login', swLogin, 'active', Gio.SettingsBindFlags.DEFAULT);
        grpMain.add(swLogin);

        const modeRow = new Adw.ComboRow({
            title: 'Режим работы',
            model: Gtk.StringList.new(MODES.map(m => m.label)),
        });
        let syncingMode = false;
        const syncModeRow = () => {
            const cur = settings.get_string('mode');
            const idx = Math.max(0, MODES.findIndex(m => m.id === cur));
            if (modeRow.selected !== idx) {
                syncingMode = true;
                modeRow.selected = idx;
                syncingMode = false;
            }
        };
        syncModeRow();
        const modeSig = settings.connect('changed::mode', syncModeRow);
        modeRow.connect('notify::selected', () => {
            if (syncingMode) return;
            const m = MODES[modeRow.selected];
            if (m && settings.get_string('mode') !== m.id) settings.set_string('mode', m.id);
        });
        grpMain.add(modeRow);

        const delayRow = Adw.SpinRow.new_with_range(5, 300, 5);
        delayRow.title = 'Задержка после входа (сек)';
        delayRow.subtitle = 'Даёт сети и службам GNOME спокойно подняться после входа';
        settings.bind('startup-delay-sec', delayRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        grpMain.add(delayRow);

        const swAur = new Adw.SwitchRow({
            title: 'Обновлять пакеты AUR',
            subtitle: 'Zen Twilight, Vesktop, ProtonPlus и другие пакеты через paru',
        });
        settings.bind('include-aur', swAur, 'active', Gio.SettingsBindFlags.DEFAULT);
        grpMain.add(swAur);

        const swEmpty = new Adw.SwitchRow({
            title: 'Уведомлять, когда обновлений нет',
            subtitle: 'По умолчанию тихо завершается, если новых пакетов нет',
        });
        settings.bind('notify-when-empty', swEmpty, 'active', Gio.SettingsBindFlags.DEFAULT);
        grpMain.add(swEmpty);

        page.add(grpMain);

        const grpActions = new Adw.PreferencesGroup({title: 'Ручное управление и диагностика'});
        const rowNow = new Adw.ActionRow({
            title: 'Проверить и обновить сейчас',
            subtitle: 'Запустит фоновое обновление немедленно и пришлёт отчёт в шторку',
        });
        const btnNow = new Gtk.Button({label: 'Запустить', valign: Gtk.Align.CENTER});
        btnNow.add_css_class('suggested-action');

        const rowLog = new Adw.ActionRow({
            title: 'Последний лог обновлений',
            subtitle: GLib.markup_escape_text(logSummaryText(), -1),
        });
        const btnLog = new Gtk.Button({
            label: 'Открыть',
            valign: Gtk.Align.CENTER,
            sensitive: GLib.file_test(LOG_PATH, GLib.FileTest.EXISTS),
        });
        btnLog.connect('clicked', () => {
            if (GLib.file_test(LOG_PATH, GLib.FileTest.EXISTS)) {
                try { Gio.Subprocess.new(['gnome-text-editor', LOG_PATH], Gio.SubprocessFlags.NONE); } catch (_e) {}
            }
        });
        rowLog.add_suffix(btnLog);

        const rowPacnew = new Adw.ActionRow({
            title: 'Конфиги .pacnew / .pacsave',
            subtitle: 'Проверка…',
        });
        let closed = false;
        const cancellable = new Gio.Cancellable();

        const refreshPacnew = () => {
            if (closed) return;
            runAsync(['pacdiff', '-o'], cancellable, out => {
                if (closed) return;
                const items = out ? out.split('\n').filter(Boolean) : [];
                rowPacnew.subtitle = items.length === 0
                    ? 'Нет неразобранных .pacnew-файлов'
                    : GLib.markup_escape_text(`Найдено (${items.length}): ${items.slice(0, 3).join(', ')}`, -1);
            });
        };
        refreshPacnew();

        const subId = Gio.DBus.session.signal_subscribe(
            'org.gnome.Shell', 'org.ux581.Updater', 'Finished',
            '/org/ux581/Updater', null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                if (closed) return;
                try {
                    const [st, cnt] = params.deepUnpack();
                    btnNow.label = 'Запустить';
                    btnNow.sensitive = true;
                    if (st === 'updated') rowNow.subtitle = `Готово: обновлено пакетов — ${cnt}`;
                    else if (st === 'proton_available') rowNow.subtitle = `Доступен новый Proton (${cnt}) — см. уведомление`;
                    else if (st === 'available') rowNow.subtitle = cnt > 0 ? `Доступны обновления: ${cnt}` : 'Доступны обновления — см. уведомление';
                    else if (st === 'deferred') rowNow.subtitle = 'Отложено: сейчас запущена игра';
                    else if (st === 'busy') rowNow.subtitle = 'Уже выполняется другой процесс обновления';
                    else if (st === 'up_to_date') rowNow.subtitle = 'Система уже актуальна';
                    else if (st === 'offline') rowNow.subtitle = 'Нет подключения к сети';
                    else if (st === 'interrupted') rowNow.subtitle = 'Прервано до завершения — запустите ещё раз';
                    else if (st === 'error') rowNow.subtitle = 'Ошибка — подробности в логе';
                    rowLog.subtitle = GLib.markup_escape_text(logSummaryText(), -1);
                    btnLog.sensitive = GLib.file_test(LOG_PATH, GLib.FileTest.EXISTS);
                    refreshPacnew();
                } catch (_e) {}
            }
        );
        window.connect('close-request', () => {
            closed = true;
            cancellable.cancel();
            try { settings.disconnect(modeSig); } catch (_e) {}
            try { Gio.DBus.session.signal_unsubscribe(subId); } catch (_e) {}
            return false;
        });

        btnNow.connect('clicked', () => {
            btnNow.label = 'Проверка…';
            btnNow.sensitive = false;
            rowNow.subtitle = 'Идёт проверка и обновление в фоне…';
            try {
                Gio.DBus.session.call(
                    'org.gnome.Shell', '/org/ux581/Updater', 'org.ux581.Updater',
                    'RunNow', null, null, Gio.DBusCallFlags.NONE, 5000, cancellable,
                    (conn, res) => {
                        if (closed || cancellable.is_cancelled()) return;
                        try {
                            const reply = conn.call_finish(res);
                            const [st] = reply.deepUnpack();
                            if (st === 'busy') {
                                rowNow.subtitle = 'Обновление уже выполняется в фоне…';
                            }
                        } catch (_e) {
                            btnNow.label = 'Запустить';
                            btnNow.sensitive = true;
                            rowNow.subtitle = 'Не удалось связаться с расширением GNOME';
                        }
                    }
                );
            } catch (_e) {
                btnNow.label = 'Запустить';
                btnNow.sensitive = true;
                rowNow.subtitle = 'Не удалось запустить проверку обновлений';
            }
        });
        rowNow.add_suffix(btnNow);
        grpActions.add(rowNow);
        grpActions.add(rowLog);
        grpActions.add(rowPacnew);

        page.add(grpActions);
        window.add(page);
    }
}
