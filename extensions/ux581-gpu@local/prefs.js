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

function readPrimeDlssPreset() {
    try {
        const [ok, bytes] = GLib.file_get_contents('/etc/ux581-gpu-oc.conf');
        if (!ok) return 'k';
        const cfg = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        const p = String(cfg?.dlss_preset ?? 'k').trim().toLowerCase();
        if (p === 'k' || p === 'e' || p === 'auto') return p;
        return 'k';
    } catch (_e) {
        return 'k';
    }
}

const DLSS_MODES = [
    {id: 'k', label: 'Preset K — Transformer (макс. чёткость)'},
    {id: 'e', label: 'Preset E — CNN (+5–10% FPS на RTX 2060)'},
    {id: 'auto', label: 'Авто (выбор самой игры)'},
];

export default class Ux581GpuPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const page = new Adw.PreferencesPage({
            title: 'Видеокарта',
            icon_name: 'video-display-symbolic',
        });

        let closed = false;
        let syncingUi = false;
        let refreshing = false;
        const cancellable = new Gio.Cancellable();
        const toast = msg => {
            if (!closed) window.add_toast(new Adw.Toast({title: msg, timeout: 3}));
        };
        const esc = s => GLib.markup_escape_text(String(s ?? ''), -1);

        // 1. Live GPU telemetry (auto-updates every 3s while window is open)
        const grpLive = new Adw.PreferencesGroup({
            title: 'Живая телеметрия видеокарт',
            description: 'Обновляется автоматически каждые 3 секунды, пока открыто окно.',
        });
        const btnRefresh = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Обновить показания и перечитать поля',
        });
        grpLive.set_header_suffix(btnRefresh);

        const rowRtx = new Adw.ActionRow({title: 'NVIDIA RTX 2060 Mobile (6 ГБ VRAM)', subtitle: 'Чтение…'});
        const rowIgpu = new Adw.ActionRow({title: 'Intel UHD 630 (рабочий стол / VA-API)', subtitle: 'Чтение…'});
        grpLive.add(rowRtx);
        grpLive.add(rowIgpu);
        page.add(grpLive);

        // 2. RTX 2060 Undervolt / OC / 80W Stock vBIOS
        const grpOc = new Adw.PreferencesGroup({
            title: 'Профиль RTX 2060 (сток vBIOS 80 Вт + NVML)',
            description: 'Хранится в /etc/ux581-gpu-oc.conf; применяется при старте, после сна и через prime-oc.',
        });
        const swOc = new Adw.SwitchRow({
            title: 'Включить профиль андервольта/разгона RTX 2060',
            subtitle: 'Управляет ux581-gpu-oc.service и поведением prime-oc',
        });

        const spinTdp = Adw.SpinRow.new_with_range(60, 80, 5);
        spinTdp.title = 'Лимит мощности TDP (Вт)';
        spinTdp.subtitle = '80 Вт — штатный потолок vBIOS RTX 2060 Mobile (60–75 Вт — тише и холоднее)';

        const spinCore = Adw.SpinRow.new_with_range(0, 200, 15);
        spinCore.title = 'Смещение ядра P0 (+МГц)';
        spinCore.subtitle = 'Оптимум для UX581GV: +150 МГц';

        const spinMem = Adw.SpinRow.new_with_range(0, 2500, 100);
        spinMem.title = 'Смещение памяти P0 (+МГц NVML)';
        spinMem.subtitle = '+2000 NVML = 8000 МГц эффективных';

        const spinMaxClk = Adw.SpinRow.new_with_range(1200, 1920, 15);
        spinMaxClk.title = 'Потолок частоты ядра (МГц)';
        spinMaxClk.subtitle = 'Оптимум под сток 80 Вт: 1605 МГц (кривая +150 МГц без лишнего вольтажа)';

        const rowPresets = new Adw.ActionRow({
            title: 'Быстрые пресеты (80 Вт)',
            subtitle: 'Подставляют значения выше; сохранение и применение по кнопке «Применить»',
        });
        const btnQuiet = new Gtk.Button({label: 'Тихий 70Вт', valign: Gtk.Align.CENTER});
        const btnOpt80 = new Gtk.Button({label: 'Оптимум 80Вт', valign: Gtk.Align.CENTER});
        rowPresets.add_suffix(btnQuiet);
        rowPresets.add_suffix(btnOpt80);

        const rowOcAct = new Adw.ActionRow({title: 'Применение профиля GPU'});
        const btnReset = new Gtk.Button({label: 'Сток', valign: Gtk.Align.CENTER});
        const btnApply = new Gtk.Button({label: 'Применить', valign: Gtk.Align.CENTER});
        btnApply.add_css_class('suggested-action');
        rowOcAct.add_suffix(btnReset);
        rowOcAct.add_suffix(btnApply);

        grpOc.add(swOc);
        grpOc.add(spinTdp);
        grpOc.add(spinCore);
        grpOc.add(spinMem);
        grpOc.add(spinMaxClk);
        grpOc.add(rowPresets);
        grpOc.add(rowOcAct);
        page.add(grpOc);

        // 3. Protective flags inspector
        const grpSafe = new Adw.PreferencesGroup({
            title: 'Защитные правила и стабильность (только просмотр)',
            description: 'Критические параметры, защищающие от зависаний Coffee Lake UHD 630 и хард-локов nvidia-open D3cold.',
        });
        const rowNvPm = new Adw.ActionRow({title: 'Питание NVIDIA и шина PCIe', subtitle: 'Чтение…'});
        const rowI915 = new Adw.ActionRow({title: 'Флаги ядра Intel i915', subtitle: 'Чтение…'});
        const rowPrime = new Adw.ComboRow({
            title: 'DLSS Super Resolution в prime-oc',
            subtitle: 'Preset K чище (DLSS 4.0 Transformer), Preset E даёт чуть больше FPS; без Preset M/L',
            model: Gtk.StringList.new(DLSS_MODES.map(m => m.label)),
        });
        const curDlss = readPrimeDlssPreset();
        rowPrime.selected = Math.max(0, DLSS_MODES.findIndex(m => m.id === curDlss));
        rowPrime.connect('notify::selected', () => {
            if (syncingUi || closed) return;
            const m = DLSS_MODES[rowPrime.selected];
            if (!m) return;
            runAsync(['sudo', '-n', SYS_CTL, 'set-dlss-preset', m.id], cancellable, (ok, _o, err) => {
                if (closed) return;
                toast(ok ? `prime-oc DLSS: ${m.label}` : `Ошибка DLSS: ${err}`);
            });
        });
        grpSafe.add(rowNvPm);
        grpSafe.add(rowI915);
        grpSafe.add(rowPrime);
        page.add(grpSafe);

        const refresh = (syncInputs = false) => {
            if (closed || (refreshing && !syncInputs)) return;
            refreshing = true;
            runAsync([SYS_CTL, 'status'], cancellable, (ok, out) => {
                refreshing = false;
                if (closed || !ok || !out) return;
                try {
                    const g = JSON.parse(out).gpu;
                    const nv = g.nvidia ?? {};
                    rowRtx.subtitle = esc(nv.pstate
                        ? `${nv.pstate} · ${nv.power_w} / ${nv.tdp_cur_w ?? nv.tdp_max_w ?? '?'} Вт (макс ${nv.tdp_max_w ?? '?'} Вт) · ${nv.temp_c} °C · ${nv.core_mhz}/${nv.mem_mhz} МГц · VRAM ${nv.vram_used}/${nv.vram_total} МиБ`
                        : g.nvidia_mismatch
                            ? `Нужна перезагрузка: драйвер NVIDIA обновлён (${g.nvidia_loaded ?? '?'} → ${g.nvidia_installed ?? '?'})`
                            : 'Нет ответа nvidia-smi');
                    rowIgpu.subtitle = esc(g.igpu || 'Нет данных ux581-igpu-stat');

                    rowNvPm.subtitle = esc(`DPM=${g.dpm_param} (без D3cold) · GPU=${g.pci_power_gpu} · HDA=${g.pci_power_hda} · USB-C/I2C: ${g.dead_usb_gone ? 'удалены' : 'есть'}`);
                    rowI915.subtitle = esc(`enable_psr=0: ${g.i915_psr_off ? 'да' : 'НЕТ'} · enable_fbc=0: ${g.i915_fbc_off ? 'да' : 'НЕТ'}`);

                    if (syncInputs) {
                        syncingUi = true;
                        const cfg = g.config ?? {};
                        swOc.active = Boolean(cfg.enabled) && Boolean(g.oc_service_enabled);
                        spinTdp.value = Math.min(80, cfg.power_limit_w ?? 80);
                        spinCore.value = cfg.core_offset ?? 150;
                        spinMem.value = cfg.mem_offset ?? 2000;
                        spinMaxClk.value = cfg.max_clock ?? 1605;
                        const dlss = String(cfg.dlss_preset ?? readPrimeDlssPreset()).trim().toLowerCase();
                        const idx = DLSS_MODES.findIndex(m => m.id === dlss);
                        if (idx >= 0) rowPrime.selected = idx;
                        syncingUi = false;
                    }
                } catch (_e) {
                    syncingUi = false;
                }
            });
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
            return false;
        });

        const applyProfile = (en, core, mem, maxc, tdp) => {
            runAsync(['sudo', '-n', SYS_CTL, 'set-gpu-oc', en ? '1' : '0', String(core), String(mem), String(maxc), String(tdp)], cancellable, (ok, _o, err) => {
                if (closed) return;
                const tdpText = err.includes('WARN power limit') ? 'лимит Вт драйвером не поддерживается' : `${tdp} Вт`;
                toast(ok ? (en ? `RTX 2060: ${tdpText} · +${core} / +${mem} / ${maxc} МГц` : 'RTX 2060 сброшена на сток') : `Ошибка GPU: ${err}`);
                refresh(true);
            });
        };

        btnRefresh.connect('clicked', () => refresh(true));
        btnQuiet.connect('clicked', () => {
            swOc.active = true; spinTdp.value = 70; spinCore.value = 150; spinMem.value = 2000; spinMaxClk.value = 1500;
            toast('Выбран «Тихий 70Вт» — нажмите «Применить»');
        });
        btnOpt80.connect('clicked', () => {
            swOc.active = true; spinTdp.value = 80; spinCore.value = 150; spinMem.value = 2000; spinMaxClk.value = 1605;
            toast('Выбран «Оптимум 80Вт» — нажмите «Применить»');
        });
        btnReset.connect('clicked', () => applyProfile(false, 0, 0, 1605, 80));
        btnApply.connect('clicked', () => applyProfile(
            swOc.active,
            Math.round(spinCore.value),
            Math.round(spinMem.value),
            Math.round(spinMaxClk.value),
            Math.round(spinTdp.value)
        ));

        refresh(true);
        window.add(page);
    }
}
