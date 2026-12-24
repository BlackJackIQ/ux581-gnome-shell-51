import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

const WORKER_BIN = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'ux581-auto-update']);
// Отдельный scope: иначе сборка идёт в cgroup самого gnome-shell с весом session.slice и гибнет вместе с ним
const WORKER_SCOPE = ['systemd-run', '--user', '--scope', '--quiet', '--collect', '--slice=background.slice'];
const PROTON_BIN = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'ux581-proton']);
const OPTIMIZE_BIN = '/usr/local/bin/ux581-optimize';
const LOG_PATH = GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'ux581-updater.log']);

const DBUS_IFACE = `<node>
  <interface name="org.ux581.Updater">
    <method name="RunNow">
      <arg type="s" direction="out" name="status"/>
    </method>
    <signal name="Finished">
      <arg type="s" name="status"/>
      <arg type="i" name="count"/>
    </signal>
  </interface>
</node>`;

export default class Ux581UpdaterExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._timerId = 0;
        this._transientTimers = new Set();
        this._running = Boolean(this._running);
        this._source = null;
        this._sourceDestroyId = 0;

        this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE, this);
        this._dbus.export(Gio.DBus.session, '/org/ux581/Updater');

        if (this._pendingResult) {
            const pending = this._pendingResult;
            this._pendingResult = null;
            this._handleResult(pending.data, pending.manual);
        }

        const stampFile = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'ux581-updater-session-ran']);
        if (this._settings.get_boolean('auto-run-on-login') && !GLib.file_test(stampFile, GLib.FileTest.EXISTS)) {
            const delay = Math.max(5, Math.min(300, this._settings.get_int('startup-delay-sec')));
            this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
                this._timerId = 0;
                try { GLib.file_set_contents(stampFile, String(Date.now())); } catch (_e) {}
                this._runUpdate(false);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    disable() {
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
        if (this._transientTimers) {
            for (const tid of this._transientTimers)
                GLib.Source.remove(tid);
            this._transientTimers.clear();
        }
        if (this._dbus) {
            this._dbus.unexport();
            this._dbus = null;
        }
        if (this._source) {
            if (this._sourceDestroyId) {
                try { this._source.disconnect(this._sourceDestroyId); } catch (_e) {}
                this._sourceDestroyId = 0;
            }
            try { this._source.destroy(); } catch (_e) {}
            this._source = null;
        }
        this._settings = null;
    }

    RunNow() {
        if (this._running) return 'busy';
        this._runUpdate(true);
        return 'started';
    }

    _getSource() {
        if (!this._source) {
            this._source = new MessageTray.Source({
                title: 'Обновление системы',
                icon: new Gio.FileIcon({file: this.dir.resolve_relative_path('icons/update-symbolic.svg')}),
            });
            this._sourceDestroyId = this._source.connect('destroy', () => {
                this._source = null;
                this._sourceDestroyId = 0;
            });
            Main.messageTray.add(this._source);
        }
        return this._source;
    }

    _notifyPersistent(title, body, urgency, actions = [], transient = false) {
        const source = this._getSource();
        const notif = new MessageTray.Notification({
            source,
            title,
            body,
            sound: new MessageTray.Sound(null, 'message-new-instant'),
            isTransient: transient,
            resident: !transient,
            urgency,
        });
        for (const [label, cb] of actions) {
            notif.addAction(label, cb);
        }
        source.addNotification(notif);
        if (transient) {
            let alive = true;
            const did = notif.connect('destroy', () => {
                alive = false;
            });
            const tid = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 6, () => {
                this._transientTimers?.delete(tid);
                if (alive) {
                    try {
                        notif.disconnect(did);
                        notif.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
                    } catch (_e) {}
                }
                return GLib.SOURCE_REMOVE;
            });
            this._transientTimers?.add(tid);
        }
    }

    _spawnDetached(argv) {
        try {
            Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
        } catch (e) {
            logError(e, 'ux581-updater: spawn failed');
        }
    }

    _formatPackages(pkgs, limit = 8) {
        if (!Array.isArray(pkgs) || pkgs.length === 0) return '';
        // Баннер GNOME убирает переводы строк, поэтому перечисление через запятую
        const shown = pkgs.slice(0, limit).join(', ');
        return pkgs.length > limit ? `${shown} и ещё ${pkgs.length - limit}` : shown;
    }

    _runUpdate(manual) {
        if (this._running || !this._settings) return;
        this._running = true;

        const mode = this._settings.get_string('mode') === 'check' ? 'check' : 'auto';
        const aur = this._settings.get_boolean('include-aur') ? '1' : '0';

        try {
            const argv = [...WORKER_SCOPE, WORKER_BIN, `--mode=${mode}`, `--aur=${aur}`];
            if (manual) argv.push('--force');
            const proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
            proc.communicate_utf8_async(null, null, (p, res) => {
                this._running = false;
                try {
                    const [, stdout] = p.communicate_utf8_finish(res);
                    // Воркер убит сигналом (выключение, выход из сеанса): это не ошибка обновления
                    if (p.get_if_signaled()) {
                        this._emitFinished('interrupted', 0);
                        return;
                    }
                    const lines = (stdout ?? '').trim().split('\n').filter(Boolean);
                    const last = lines.length > 0 ? lines[lines.length - 1] : '{}';
                    const data = JSON.parse(last);
                    if (!this._settings) {
                        this._pendingResult = {data, manual};
                        return;
                    }
                    this._handleResult(data, manual);
                } catch (e) {
                    logError(e, 'ux581-updater: parse worker output failed');
                    if (this._settings)
                        this._emitFinished('error', 0);
                }
            });
        } catch (e) {
            this._running = false;
            logError(e, 'ux581-updater: failed to launch worker');
            this._emitFinished('error', 0);
        }
    }

    _emitFinished(status, count) {
        try {
            this._dbus?.emit_signal('Finished', new GLib.Variant('(si)', [String(status), Number(count ?? 0)]));
        } catch (_e) {}
    }

    _handleResult(d, manual) {
        const status = d.status ?? 'error';
        const count = Number(d.count ?? 0);
        const logFile = d.log ?? LOG_PATH;
        const pacnew = Array.isArray(d.pacnew) ? d.pacnew : [];
        const pacnewNote = pacnew.length > 0 ? `\n\n⚠ Новые .pacnew:\n${pacnew.slice(0, 4).join('\n')}` : '';

        const openLog = () => {
            if (GLib.file_test(logFile, GLib.FileTest.EXISTS))
                this._spawnDetached(['gnome-text-editor', logFile]);
        };
        const openTermUpdate = () => this._spawnDetached([
            'ptyxis', '--', 'bash', '-lc', `${OPTIMIZE_BIN} update; echo; read -rp "Нажмите Enter для закрытия..."`,
        ]);
        const openKernelUpdate = () => {
            const cmd = d.nvidia_pending ? `${OPTIMIZE_BIN} update` : `${OPTIMIZE_BIN} kernel-update`;
            this._spawnDetached([
                'ptyxis', '--', 'bash', '-lc', `${cmd}; echo; read -rp "Нажмите Enter для закрытия..."`,
            ]);
        };
        const openProtonUpdate = () => this._spawnDetached([
            'ptyxis', '--', 'bash', '-lc', `${PROTON_BIN} update; echo; read -rp "Нажмите Enter для закрытия..."`,
        ]);
        const doReboot = () => this._spawnDetached(['gnome-session-quit', '--reboot']);
        const protonPending = Array.isArray(d.proton_pending) ? d.proton_pending : [];
        const hotOutdated = Array.isArray(d.hot_outdated) ? d.hot_outdated : [];
        const protonNote = protonPending.length > 0
            ? `\n\n🎮 Доступен новый Proton:\n${protonPending.join('\n')}`
            : '';
        const hotNote = hotOutdated.length > 0
            ? `\n\n⚙ Требуется пересборка -O3 (${hotOutdated.length}): ${hotOutdated.slice(0, 6).join(', ')}${hotOutdated.length > 6 ? '…' : ''}`
            : '';

        if (status === 'updated') {
            const notes = [];
            if (d.nvidia_pending)
                notes.push(`NVIDIA ${d.nvidia_pending}`);
            if (d.kernel_pending)
                notes.push(`ядро ${d.kernel_pending}${d.kernel_major_bump ? ' (новая ветка)' : ''}`);
            const nvNote = d.kernel_sync_needed
                ? `\n\n⚠ Требуется локальная сборка: ${notes.join(' + ') || 'ядро / NVIDIA'}.`
                : '';
            const arkNote = d.arknights_deferred ? '\n\n⏳ Русификатор Arknights отложен (игра запущена).' : '';
            const rebootNote = d.needs_reboot ? '\n\n⚠ Обновлены ядро/прошивка/драйвер — рекомендуется перезагрузка.' : '';
            const body = `${this._formatPackages(d.packages, 8)}${nvNote}${hotNote}${protonNote}${arkNote}${pacnewNote}${rebootNote}`.trim();
            const actions = [];
            if (count === 0 && !d.kernel_sync_needed && protonPending.length > 0) {
                actions.push(['Обновить Proton', openProtonUpdate], ['Открыть лог', openLog]);
            } else {
                actions.push(['Открыть лог', openLog]);
                if (d.kernel_sync_needed) actions.push(['Собрать ядро / NVIDIA', openKernelUpdate]);
                if (protonPending.length > 0) actions.push(['Обновить Proton', openProtonUpdate]);
                if (d.needs_reboot) actions.push(['Перезагрузить', doReboot]);
            }
            const title = count > 0
                ? `Обновлено пакетов: ${count}`
                : d.kernel_sync_needed
                    ? `Доступна сборка: ${notes.join(' + ') || 'ядро / NVIDIA'}`
                    : 'Доступен новый Proton';
            this._notifyPersistent(title, body, MessageTray.Urgency.NORMAL, actions);
        } else if (status === 'proton_available') {
            const body = protonPending.join('\n');
            this._notifyPersistent(
                'Доступен новый Proton',
                body || 'Доступна новая версия GE-Proton / dwproton.',
                MessageTray.Urgency.NORMAL,
                [['Обновить Proton', openProtonUpdate]]
            );
            this._emitFinished('proton_available', protonPending.length);
            return;
        } else if (status === 'available') {
            const notes = [];
            if (d.nvidia_pending)
                notes.push(`NVIDIA ${d.nvidia_pending}`);
            if (d.kernel_pending)
                notes.push(`ядро ${d.kernel_pending}${d.kernel_major_bump ? ' (новая ветка)' : ''}`);
            const nvNote = d.kernel_sync_needed
                ? `\n\n⚠ Требуется локальная сборка: ${notes.join(' + ') || 'ядро / NVIDIA'}.`
                : '';
            const body = `${this._formatPackages(d.packages, 8)}${nvNote}${hotNote}${protonNote}`.trim();
            const actions = [];
            if (count > 0 || hotOutdated.length > 0) actions.push(['Обновить в терминале', openTermUpdate]);
            if (d.kernel_sync_needed) actions.push(['Собрать ядро / NVIDIA', openKernelUpdate]);
            if (protonPending.length > 0) actions.push(['Обновить Proton', openProtonUpdate]);
            const title = count > 0
                ? `Доступны обновления: ${count}`
                : d.kernel_sync_needed
                    ? `Доступна сборка: ${notes.join(' + ') || 'ядро / NVIDIA'}`
                    : protonPending.length > 0
                        ? 'Доступен новый Proton'
                        : hotOutdated.length > 0
                            ? `Требуется пересборка -O3: ${hotOutdated.length}`
                            : 'Доступны обновления';
            this._notifyPersistent(title, body, MessageTray.Urgency.NORMAL, actions);
        } else if (status === 'busy') {
            if (manual) {
                this._notifyPersistent('Обновление уже выполняется', 'Другой процесс автообновления активен.', MessageTray.Urgency.NORMAL, [], true);
            }
            this._emitFinished('busy', 0);
            return;
        } else if (status === 'error') {
            const reason = d.error ?? 'неизвестная ошибка';
            // Пакеты встали, не удался только один из шагов после них
            const partial = d.partial === true && count > 0;
            const list = count > 0 ? `\n\nОбновлено: ${this._formatPackages(d.packages, 4)}.` : '';
            this._notifyPersistent(
                partial ? `Обновлено пакетов: ${count}, но не всё удалось` : 'Ошибка автообновления системы',
                `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.${list}${pacnewNote}`,
                partial ? MessageTray.Urgency.NORMAL : MessageTray.Urgency.CRITICAL,
                [['Открыть лог', openLog], ['Починить в терминале', openTermUpdate]]
            );
        } else if (status === 'up_to_date' && d.deferred === 'gaming') {
            if (manual) {
                this._notifyPersistent('Обновление отложено', 'Сейчас запущена игра.', MessageTray.Urgency.NORMAL, [], true);
            }
            this._emitFinished('deferred', 0);
            return;
        } else if (status === 'up_to_date' && (manual || this._settings.get_boolean('notify-when-empty'))) {
            this._notifyPersistent('Система актуальна', 'Новых пакетов нет.', MessageTray.Urgency.NORMAL, [], true);
        } else if (status === 'offline' && manual) {
            this._notifyPersistent('Нет сети', 'Не удалось проверить обновления системы.', MessageTray.Urgency.NORMAL, [], true);
        }

        this._emitFinished(status, count);
    }
}
