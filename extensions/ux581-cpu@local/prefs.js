import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const SYS_CTL = '/usr/local/bin/ux581-sys-ctl';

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

export default class Ux581CpuPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({
            title: 'Процессор и кулеры',
            icon_name: 'computer-symbolic',
        });

        let closed = false;
        const cancellable = new Gio.Cancellable();
        const toast = msg => {
            if (!closed) window.add_toast(new Adw.Toast({title: msg, timeout: 3}));
        };
        const esc = s => GLib.markup_escape_text(String(s ?? ''), -1);
        let syncingUi = false;
        let refreshing = false;

        // 1. Live telemetry (auto-updates every 3s while window is open)
        const grpLive = new Adw.PreferencesGroup({
            title: 'Текущее состояние CPU (i7-9750H)',
            description: 'Показатели обновляются автоматически каждые 3 секунды, пока открыто это окно.',
        });
        const btnRefresh = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Обновить телеметрию и перечитать поля',
        });
        grpLive.set_header_suffix(btnRefresh);

        const rowMetrics = new Adw.ActionRow({title: 'Частота, температура и профиль', subtitle: 'Чтение…'});
        const rowFans = new Adw.ActionRow({title: 'Вентиляторы ASUS WMI', subtitle: 'Чтение…'});
        const rowRapl = new Adw.ActionRow({title: 'Лимиты RAPL (MSR / MMIO)', subtitle: 'Чтение…'});
        const rowUv = new Adw.ActionRow({title: 'Андервольт (intel-undervolt)', subtitle: 'Чтение…'});
        const rowBat = new Adw.ActionRow({title: 'Аккумулятор (UPower)', subtitle: 'Чтение…'});
        grpLive.add(rowMetrics);
        grpLive.add(rowFans);
        grpLive.add(rowRapl);
        grpLive.add(rowUv);
        grpLive.add(rowBat);
        page.add(grpLive);

        // 2. Cooling & HWP
        const grpCool = new Adw.PreferencesGroup({title: 'Охлаждение и планировщик'});
        const swFans = new Adw.SwitchRow({
            title: 'Синхронизация кулеров с профилем питания',
            subtitle: 'Производительность — максимум (pwm=0), Баланс и Энергосбережение — авто (pwm=2)',
        });
        settings.bind('sync-fans-with-profile', swFans, 'active', Gio.SettingsBindFlags.DEFAULT);
        grpCool.add(swFans);

        const rowPwm = new Adw.ActionRow({
            title: 'Ручной режим вентиляторов',
            subtitle: 'Мгновенная запись в asus-nb-wmi pwm1_enable + GPU fan2 (acpi_call)',
        });
        const btnPwmAuto = new Gtk.Button({label: 'Авто', valign: Gtk.Align.CENTER});
        const btnPwmMax = new Gtk.Button({label: 'Максимум', valign: Gtk.Align.CENTER});
        rowPwm.add_suffix(btnPwmAuto);
        rowPwm.add_suffix(btnPwmMax);
        grpCool.add(rowPwm);

        const swHwp = new Adw.SwitchRow({
            title: 'Intel HWP Dynamic Boost',
            subtitle: 'Быстрый разгон частот при всплесках нагрузки (/etc/tmpfiles.d/ux581-cpu.conf)',
        });
        grpCool.add(swHwp);
        page.add(grpCool);

        // 3. RAPL Power Limits
        const grpRapl = new Adw.PreferencesGroup({
            title: 'Лимиты мощности RAPL',
            description: 'Применяются сразу в MSR+MMIO и сохраняются в udev-правиле (80-ux581-hw.rules) и ux581-hw-tune.service.',
        });
        const spinPl1 = Adw.SpinRow.new_with_range(25, 75, 5);
        spinPl1.title = 'PL1 — длительный лимит (Вт)';
        spinPl1.subtitle = '45 Вт — тише, 60 Вт — баланс, 75 Вт — максимум на 230 Вт БП';
        const spinPl2 = Adw.SpinRow.new_with_range(45, 105, 5);
        spinPl2.title = 'PL2 — кратковременный буст (Вт)';
        spinPl2.subtitle = 'Обычно 90–95 Вт для быстрого отклика и старта задач';
        grpRapl.add(spinPl1);
        grpRapl.add(spinPl2);

        const rowRaplAct = new Adw.ActionRow({
            title: 'Пресеты и применение RAPL',
            subtitle: 'Кнопки пресетов подставляют значения выше; сохранение по кнопке «Применить»',
        });
        const btnRapl45 = new Gtk.Button({label: '45 / 60', valign: Gtk.Align.CENTER});
        const btnRapl60 = new Gtk.Button({label: '60 / 90', valign: Gtk.Align.CENTER});
        const btnRapl75 = new Gtk.Button({label: '75 / 95', valign: Gtk.Align.CENTER});
        const btnRaplApply = new Gtk.Button({label: 'Применить', valign: Gtk.Align.CENTER});
        btnRaplApply.add_css_class('suggested-action');
        rowRaplAct.add_suffix(btnRapl45);
        rowRaplAct.add_suffix(btnRapl60);
        rowRaplAct.add_suffix(btnRapl75);
        rowRaplAct.add_suffix(btnRaplApply);
        grpRapl.add(rowRaplAct);
        page.add(grpRapl);

        // 4. Undervolt
        const grpUv = new Adw.PreferencesGroup({
            title: 'Андервольт (intel-undervolt)',
            description: 'Встройка GPU (1) и iGPU Unslice (4) принудительно заблокированы на 0 mV. Поверх AC Loadline 1.40 mOhm не опускать CPU (0) ниже -120 mV (риск MCE).',
        });
        const spinCpuUv = Adw.SpinRow.new_with_range(-120, 0, 5);
        spinCpuUv.title = 'CPU (0) смещение (mV)';
        const spinCacheUv = Adw.SpinRow.new_with_range(-120, 0, 5);
        spinCacheUv.title = 'CPU Cache (2) смещение (mV)';
        spinCacheUv.subtitle = 'При редких крашах под нагрузкой первым снижай Cache до -100 mV';
        grpUv.add(spinCpuUv);
        grpUv.add(spinCacheUv);

        const rowUvAct = new Adw.ActionRow({
            title: 'Пресеты и применение андервольта',
            subtitle: 'Подставляют значения без мгновенной записи; применение по кнопке «Применить»',
        });
        const btnUv120 = new Gtk.Button({label: '-120 / -120', valign: Gtk.Align.CENTER});
        const btnUvSafe = new Gtk.Button({label: '-110 / -100', valign: Gtk.Align.CENTER});
        const btnUvStock = new Gtk.Button({label: '0 / 0', valign: Gtk.Align.CENTER});
        const btnUvApply = new Gtk.Button({label: 'Применить', valign: Gtk.Align.CENTER});
        btnUvApply.add_css_class('suggested-action');
        rowUvAct.add_suffix(btnUv120);
        rowUvAct.add_suffix(btnUvSafe);
        rowUvAct.add_suffix(btnUvStock);
        rowUvAct.add_suffix(btnUvApply);
        grpUv.add(rowUvAct);
        page.add(grpUv);

        const refresh = (syncInputs = false) => {
            if (closed || (refreshing && !syncInputs)) return;
            refreshing = true;
            runAsync([SYS_CTL, 'status'], cancellable, (ok, out) => {
                refreshing = false;
                if (closed || !ok || !out) return;
                try {
                    const c = JSON.parse(out).cpu;
                    rowMetrics.subtitle = esc(`Профиль: ${c.profile} (EPP: ${c.epp ?? '?'}) · ${c.freq_mhz ?? '?'} МГц · ${c.temp_c ?? '?'} °C`);
                    const f = c.fans ?? {};
                    rowFans.subtitle = esc(`CPU: ${f.fan1} RPM (pwm=${f.pwm1}) · GPU: ${f.fan2} RPM`);
                    rowRapl.subtitle = esc(`MSR: ${c.pl1_w} / ${c.pl2_w} Вт · MMIO: ${c.pl1_mmio_w} / ${c.pl2_mmio_w} Вт`);
                    const u = c.undervolt ?? {};
                    rowUv.subtitle = esc(`CPU: ${u.cpu} mV · Cache: ${u.cache} mV · GPU/Unslice: ${u.gpu}/${u.unslice} mV`);
                    const up = c.upower_charge ?? {};
                    const upOn = Boolean(up.enabled);
                    const ecLim = c.charge_limit ?? '?';
                    const batMode = upOn ? `ВКЛ (EC: ${ecLim}%)` : `ВЫКЛ (до 100%, EC: ${ecLim}%)`;
                    rowBat.subtitle = esc(`Заряд: ${c.bat_capacity ?? '?'}% (${c.bat_status ?? '?'}) · Лимит: ${batMode} · Настройки → Питание`);
                    if (syncInputs) {
                        syncingUi = true;
                        swHwp.active = Boolean(c.hwp_boost);
                        if (c.pl1_w >= 25) spinPl1.value = c.pl1_w;
                        if (c.pl2_w >= 45) spinPl2.value = c.pl2_w;
                        spinCpuUv.value = u.cpu ?? -120;
                        spinCacheUv.value = u.cache ?? -120;
                        syncingUi = false;
                    }
                } catch (_e) {
                    syncingUi = false;
                }
            });
        };

        const pendingTimers = new Set();
        const delayedRefresh = (ms = 400) => {
            if (closed) return;
            const tid = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                pendingTimers.delete(tid);
                if (!closed) refresh(false);
                return GLib.SOURCE_REMOVE;
            });
            pendingTimers.add(tid);
        };
        let timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            if (closed) return GLib.SOURCE_REMOVE;
            refresh(false);
            return GLib.SOURCE_CONTINUE;
        });
        window.connect('close-request', () => {
            closed = true;
            cancellable.cancel();
            if (timerId) {
                GLib.Source.remove(timerId);
                timerId = 0;
            }
            for (const tid of pendingTimers) GLib.Source.remove(tid);
            pendingTimers.clear();
            return false;
        });

        btnRefresh.connect('clicked', () => refresh(true));
        btnPwmAuto.connect('clicked', () => {
            runAsync(['sudo', '-n', SYS_CTL, 'set-pwm', 'auto'], cancellable, ok => {
                if (closed) return;
                toast(ok ? 'Кулеры CPU+GPU: Авто (pwm=2)' : 'Ошибка переключения кулеров');
                delayedRefresh(400);
            });
        });
        btnPwmMax.connect('clicked', () => {
            runAsync(['sudo', '-n', SYS_CTL, 'set-pwm', 'max'], cancellable, ok => {
                if (closed) return;
                toast(ok ? 'Кулеры CPU+GPU: Максимум (pwm=0)' : 'Ошибка переключения кулеров');
                delayedRefresh(400);
            });
        });
        swHwp.connect('notify::active', () => {
            if (syncingUi || closed) return;
            const desired = swHwp.active;
            runAsync(['sudo', '-n', SYS_CTL, 'set-hwp-boost', desired ? '1' : '0'], cancellable, ok => {
                if (closed) return;
                toast(ok ? `HWP Dynamic Boost: ${desired ? 'вкл' : 'выкл'}` : 'Ошибка записи HWP');
                refresh(false);
            });
        });

        btnRapl45.connect('clicked', () => { spinPl1.value = 45; spinPl2.value = 60; toast('Выбран пресет 45 / 60 Вт — нажмите «Применить»'); });
        btnRapl60.connect('clicked', () => { spinPl1.value = 60; spinPl2.value = 90; toast('Выбран пресет 60 / 90 Вт — нажмите «Применить»'); });
        btnRapl75.connect('clicked', () => { spinPl1.value = 75; spinPl2.value = 95; toast('Выбран пресет 75 / 95 Вт — нажмите «Применить»'); });
        btnRaplApply.connect('clicked', () => {
            const p1 = Math.round(spinPl1.value);
            const p2 = Math.round(spinPl2.value);
            runAsync(['sudo', '-n', SYS_CTL, 'set-rapl', String(p1), String(p2)], cancellable, (ok, out, err) => {
                if (closed) return;
                toast(ok ? (out || `RAPL ${p1}/${p2} Вт применён`) : `Ошибка RAPL: ${err}`);
                refresh(true);
            });
        });

        btnUv120.connect('clicked', () => { spinCpuUv.value = -120; spinCacheUv.value = -120; toast('Выбран пресет -120 / -120 mV — нажмите «Применить»'); });
        btnUvSafe.connect('clicked', () => { spinCpuUv.value = -110; spinCacheUv.value = -100; toast('Выбран безопасный пресет -110 / -100 mV — нажмите «Применить»'); });
        btnUvStock.connect('clicked', () => { spinCpuUv.value = 0; spinCacheUv.value = 0; toast('Выбран сток 0 / 0 mV — нажмите «Применить»'); });
        btnUvApply.connect('clicked', () => {
            const cpu = Math.round(spinCpuUv.value);
            const cache = Math.round(spinCacheUv.value);
            runAsync(['sudo', '-n', SYS_CTL, 'set-undervolt', String(cpu), String(cache)], cancellable, (ok, out, err) => {
                if (closed) return;
                toast(ok ? (out || `Андервольт ${cpu}/${cache} mV применён`) : `Ошибка андервольта: ${err}`);
                refresh(true);
            });
        });

        refresh(true);
        window.add(page);
    }
}
