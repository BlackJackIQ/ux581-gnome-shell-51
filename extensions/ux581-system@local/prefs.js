import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const SYS_CTL = '/usr/local/bin/ux581-sys-ctl';
const HOME = GLib.get_home_dir();
const OBS_SYNC = GLib.build_filenamev([HOME, '.local', 'bin', 'ux581-obsidian-sync']);
const OBS_BACKUP = GLib.build_filenamev([HOME, '.local', 'bin', 'ux581-obsidian-backup']);
const OBS_SNAP = GLib.build_filenamev([HOME, 'Documents', 'Obsidian', 'Железо', 'ASUS Zenbook Duo UX581GV I7-9750H.md']);

function obsSnapSummary() {
    try {
        const f = Gio.File.new_for_path(OBS_SNAP);
        if (!f.query_exists(null)) return 'Слепок ещё не создан';
        const info = f.query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
        const dt = info.get_modification_date_time();
        const stamp = dt ? dt.to_local().format('%d.%m.%Y %H:%M') : '';
        return stamp ? `Слепок обновлён: ${stamp} · Git + зеркало External` : 'Слепок готов · Git + зеркало External';
    } catch (_e) {
        return 'Слепок Obsidian';
    }
}

function runAsync(argv, cancellable, cb) {
    try {
        const p = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        p.communicate_utf8_async(null, cancellable, (proc, res) => {
            if (cancellable?.is_cancelled()) return;
            try {
                const [, out, err] = proc.communicate_utf8_finish(res);
                cb(proc.get_successful(), (out ?? '').trim(), (err ?? '').trim());
            } catch (_e) {
                if (!cancellable?.is_cancelled()) cb(false, '', String(_e));
            }
        });
    } catch (e) {
        if (!cancellable?.is_cancelled()) cb(false, '', String(e));
    }
}

export default class Ux581SystemPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const page = new Adw.PreferencesPage({
            title: 'Система и сеть',
            icon_name: 'network-wired-symbolic',
        });

        let closed = false;
        const cancellable = new Gio.Cancellable();
        window.connect('close-request', () => {
            closed = true;
            cancellable.cancel();
            return false;
        });

        const toast = msg => {
            if (!closed) window.add_toast(new Adw.Toast({title: msg, timeout: 3}));
        };
        const esc = s => GLib.markup_escape_text(String(s ?? ''), -1);
        let syncingUi = false;

        // 1. Network, DNS & Bluetooth
        const grpNet = new Adw.PreferencesGroup({title: 'Сеть, DNS, Wi-Fi 6 и Bluetooth'});
        const btnRefresh = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Обновить системные показатели',
        });
        grpNet.set_header_suffix(btnRefresh);

        const swQuad9 = new Adw.SwitchRow({
            title: 'Шифрованный DNS Quad9 DoT (systemd-resolved)',
            subtitle: 'Строгий DNS-over-TLS без утечки на DHCP-DNS (/etc/systemd/resolved.conf.d/quad9.conf)',
        });
        const rowTcp = new Adw.ActionRow({title: 'Сетевой стек TCP (sysctl)', subtitle: 'Чтение…'});
        const rowWifi = new Adw.ActionRow({title: 'Wi-Fi Intel AX200 и Bluetooth', subtitle: 'Чтение…'});
        grpNet.add(swQuad9);
        grpNet.add(rowTcp);
        grpNet.add(rowWifi);
        page.add(grpNet);

        // 2. Memory & Storage
        const grpMem = new Adw.PreferencesGroup({title: 'Память (32 ГБ + zram0) и NVMe'});
        const swThp = new Adw.SwitchRow({
            title: 'THP defrag: defer+madvise (иначе madvise)',
            subtitle: 'Отзывчивость десктопа без пауз компакции (/etc/tmpfiles.d/cachy-thp.conf)',
        });
        const rowZram = new Adw.ActionRow({title: 'Своп в ОЗУ (zram0)', subtitle: 'Чтение…'});
        const rowVm = new Adw.ActionRow({title: 'Тюнинг памяти VM и NVMe', subtitle: 'Чтение…'});
        grpMem.add(swThp);
        grpMem.add(rowZram);
        grpMem.add(rowVm);
        page.add(grpMem);

        // 3. Maintenance, Keys Bridge & Kernel
        const grpSys = new Adw.PreferencesGroup({title: 'Службы, обслуживание и параметры ядра'});
        const rowKeys = new Adw.ActionRow({
            title: 'Мост аппаратных кнопок (ux581-keys.service)',
            subtitle: 'Чтение…',
        });
        const btnRestartKeys = new Gtk.Button({label: 'Перезапустить', valign: Gtk.Align.CENTER});
        rowKeys.add_suffix(btnRestartKeys);

        const swPaccache = new Adw.SwitchRow({
            title: 'Еженедельный таймер paccache.timer',
            subtitle: 'Доп. страховка (хук 95-ux581-clean-pkgcache уже чистит кэш до 0 после каждого pacman)',
        });
        const rowJournal = new Adw.ActionRow({title: 'Журнал systemd (лимит 32M)', subtitle: 'Чтение…'});
        const btnVacuum = new Gtk.Button({label: 'Сжать до 20M', valign: Gtk.Align.CENTER});
        rowJournal.add_suffix(btnVacuum);

        const rowKernel = new Adw.ActionRow({title: 'Ядро, Watchdog и ntsync', subtitle: 'Чтение…'});
        const rowObs = new Adw.ActionRow({
            title: 'База знаний Obsidian (UX581GV)',
            subtitle: esc(obsSnapSummary()),
        });
        const btnObsSync = new Gtk.Button({label: 'Обновить слепок', valign: Gtk.Align.CENTER});
        const btnObsBak = new Gtk.Button({label: 'Бэкап', valign: Gtk.Align.CENTER});
        rowObs.add_suffix(btnObsSync);
        rowObs.add_suffix(btnObsBak);

        grpSys.add(rowKeys);
        grpSys.add(swPaccache);
        grpSys.add(rowJournal);
        grpSys.add(rowObs);
        grpSys.add(rowKernel);
        page.add(grpSys);

        const refresh = () => {
            if (closed) return;
            runAsync(['systemctl', '--user', 'is-active', 'ux581-keys.service'], cancellable, (_ok, out) => {
                if (closed) return;
                rowKeys.subtitle = out === 'active'
                    ? 'Активен (кнопки над тачпадом, Fn+F10/F12 и Caps Lock)'
                    : esc(`Статус: ${out || 'неактивен'}`);
            });
            runAsync([SYS_CTL, 'status'], cancellable, (ok, out) => {
                if (closed || !ok || !out) return;
                try {
                    const s = JSON.parse(out).system;
                    syncingUi = true;
                    swQuad9.active = Boolean(s.quad9_enabled);
                    rowTcp.subtitle = esc(`${s.tcp_cc} + ${s.qdisc} · буферы ${s.rmem_max_mb} МиБ · slow_start_after_idle=${s.tcp_slow_start} · mtu_probing=${s.tcp_mtu_probing}`);
                    rowWifi.subtitle = esc(`Wi-Fi ${s.wifi_regdom} (power_save=${s.wifi_powersave}) · DoT: ${s.dot_active ? 'да' : 'нет'} · Bluetooth FastConnectable: ${s.bt_fast_connect ? 'да' : 'нет'}`);
                    swThp.active = (s.thp_defrag === 'defer+madvise');
                    rowZram.subtitle = esc(s.zram || 'zram0 не активен');
                    rowVm.subtitle = esc(`THP=${s.thp_defrag} · watermark_boost=${s.wm_boost} · compaction=${s.compaction} · NVMe=${s.nvme_sched}`);
                    swPaccache.active = Boolean(s.paccache_active);
                    rowJournal.subtitle = esc(`Занято на диске: ${s.journal_size || '?'}`);
                    rowKernel.subtitle = esc(`Linux ${s.kernel} · nowatchdog: ${s.nowatchdog ? 'да' : 'нет'} · zswap=0: ${s.zswap_off ? 'да' : 'нет'} · ntsync: ${s.ntsync ? 'активен' : 'нет'}`);
                } catch (_e) {
                } finally {
                    syncingUi = false;
                }
            });
        };

        btnRefresh.connect('clicked', refresh);
        btnRestartKeys.connect('clicked', () => {
            runAsync(['systemctl', '--user', 'restart', 'ux581-keys.service'], cancellable, ok => {
                if (closed) return;
                toast(ok ? 'ux581-keys.service перезапущен' : 'Ошибка перезапуска ux581-keys.service');
                refresh();
            });
        });
        swQuad9.connect('notify::active', () => {
            if (syncingUi || closed) return;
            const desired = swQuad9.active;
            runAsync(['sudo', '-n', SYS_CTL, 'set-quad9', desired ? '1' : '0'], cancellable, (ok, _o, err) => {
                if (closed) return;
                toast(ok ? `Quad9 DoT: ${desired ? 'включён' : 'отключён'}` : `Ошибка DNS: ${err}`);
                refresh();
            });
        });
        swThp.connect('notify::active', () => {
            if (syncingUi || closed) return;
            const mode = swThp.active ? 'defer+madvise' : 'madvise';
            runAsync(['sudo', '-n', SYS_CTL, 'set-thp', mode], cancellable, (ok, _o, err) => {
                if (closed) return;
                toast(ok ? `THP defrag: ${mode}` : `Ошибка THP: ${err}`);
                refresh();
            });
        });
        swPaccache.connect('notify::active', () => {
            if (syncingUi || closed) return;
            const desired = swPaccache.active;
            runAsync(['sudo', '-n', SYS_CTL, 'set-paccache', desired ? '1' : '0'], cancellable, (ok, _o, err) => {
                if (closed) return;
                toast(ok ? `paccache.timer: ${desired ? 'включён' : 'отключён'}` : `Ошибка таймера: ${err}`);
                refresh();
            });
        });
        btnVacuum.connect('clicked', () => {
            runAsync(['sudo', '-n', SYS_CTL, 'vacuum-journal'], cancellable, (ok, _o, err) => {
                if (closed) return;
                toast(ok ? 'Журнал systemd сжат до 20 МиБ' : `Ошибка очистки: ${err}`);
                refresh();
            });
        });
        btnObsSync.connect('clicked', () => {
            runAsync([OBS_SYNC], cancellable, (ok, out, err) => {
                if (closed) return;
                toast(ok ? (out || 'Слепок Obsidian обновлён') : `Ошибка синка: ${err}`);
                rowObs.subtitle = esc(obsSnapSummary());
            });
        });
        btnObsBak.connect('clicked', () => {
            runAsync([OBS_BACKUP], cancellable, (ok, out, err) => {
                if (closed) return;
                toast(ok ? (out || 'Бэкап Obsidian выполнен') : `Ошибка бэкапа: ${err}`);
                rowObs.subtitle = esc(obsSnapSummary());
            });
        });

        refresh();
        window.add(page);
    }
}
