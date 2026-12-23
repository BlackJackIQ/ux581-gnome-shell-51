import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const HOME = GLib.get_home_dir();
const DSP_BIN = GLib.build_filenamev([HOME, '.local', 'bin', 'ux581-audio-dsp']);
const ANALOG_SINK = 'alsa_output.pci-0000_00_1f.3.analog-stereo';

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

function spinFloat(title, subtitle, min, max, step, digits) {
    const row = Adw.SpinRow.new_with_range(min, max, step);
    row.title = title;
    if (subtitle) row.subtitle = subtitle;
    row.digits = digits;
    return row;
}

export default class Ux581AudioPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({
            title: 'Аудио DSP',
            icon_name: 'audio-speakers-symbolic',
        });

        let closed = false;
        const cancellable = new Gio.Cancellable();
        const toast = msg => {
            if (!closed) window.add_toast(new Adw.Toast({title: msg, timeout: 3}));
        };

        // 1. Live status & instant A/B
        const grpLive = new Adw.PreferencesGroup({title: 'Студийный PipeWire LV2 DSP'});
        const btnRefresh = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Обновить статус аудио',
        });
        grpLive.set_header_suffix(btnRefresh);

        const rowState = new Adw.ActionRow({title: 'Состояние цепочки', subtitle: 'Чтение…'});
        const rowSink = new Adw.ActionRow({title: 'Устройство вывода по умолчанию', subtitle: 'Чтение…'});
        const btnFixSink = new Gtk.Button({label: 'Вернуть Встроенное аудио', valign: Gtk.Align.CENTER, visible: false});
        rowSink.add_suffix(btnFixSink);
        grpLive.add(rowState);
        grpLive.add(rowSink);

        const rowToggle = new Adw.ActionRow({
            title: 'Мгновенное A/B переключение (без перезапуска)',
            subtitle: 'Переключает Smart Filter вживую прямо во время воспроизведения',
        });
        const btnOn = new Gtk.Button({label: 'DSP Вкл', valign: Gtk.Align.CENTER});
        const btnOff = new Gtk.Button({label: 'Байпас', valign: Gtk.Align.CENTER});
        const btnRestart = new Gtk.Button({label: 'Перезапуск PipeWire', valign: Gtk.Align.CENTER});
        rowToggle.add_suffix(btnOn);
        rowToggle.add_suffix(btnOff);
        rowToggle.add_suffix(btnRestart);
        grpLive.add(rowToggle);

        const swJack = new Adw.SwitchRow({
            title: 'Авто-байпас на наушниках 3.5 мм',
            subtitle: 'Автоматически отключает DSP динамиков при подключении джека и переподключается после рестарта PipeWire',
        });
        settings.bind('auto-audio-dsp-jack', swJack, 'active', Gio.SettingsBindFlags.DEFAULT);
        grpLive.add(swJack);
        page.add(grpLive);

        // 2. Stage 1: Acoustic Speaker EQ
        const grpEq = new Adw.PreferencesGroup({
            title: 'Каскад 1 — Акустический эквалайзер динамиков',
            description: 'Правки записываются в 60-ux581-speaker-eq.conf и применяются кнопкой ниже.',
        });
        const spHpf = spinFloat('ФВЧ защита саб-баса (HPF, Гц)', 'Отсекает ниже 90 Гц, убирая перегруз и дребезг микродинамиков', 50, 120, 5, 0);
        const spLow = spinFloat('Мид-бас 145 Гц (дБ)', 'Плотность и ударность низа без перегруза хода диффузора', -6, 8, 0.2, 1);
        const spBox = spinFloat('Коробочность корпуса 420 Гц (дБ)', 'Вырез гула корпуса ноутбука', -6, 4, 0.2, 1);
        const spCone = spinFloat('Резонанс диффузора 3.4 кГц (дБ)', 'Смягчение крикливости и металлического резонанса', -6, 4, 0.2, 1);
        const spAir = spinFloat('Высокие 9 кГц (дБ)', 'Сглаживание песка и шипения на громкости выше 60%', -6, 6, 0.2, 1);
        grpEq.add(spHpf);
        grpEq.add(spLow);
        grpEq.add(spBox);
        grpEq.add(spCone);
        grpEq.add(spAir);
        page.add(grpEq);

        // 3. Stages 2, 3, 4 + Resampler
        const grpDyn = new Adw.PreferencesGroup({title: 'Каскады 2–4 — Де-эссер, стерео, лимитер и ресемплер'});
        const swDeess = new Adw.SwitchRow({
            title: 'Каскад 2 — LSP De-esser Stereo (3.8–12 кГц)',
            subtitle: 'Ловит резкий «песок» и шипящие, не трогая 90–3400 Гц',
        });
        const spDeessTh = spinFloat('Порог де-эссера (thresh)', 'Ниже значение — сильнее гасит шипящие пики (эталон 0.028)', 0.010, 0.25, 0.002, 3);

        const swStereo = new Adw.SwitchRow({
            title: 'Каскад 3 — Calf StereoTools (M/S расширение)',
            subtitle: 'Оставляет вокал и бас (Mid) на 0 дБ, расширяя боковую сцену (Side)',
        });
        const spSlev = spinFloat('Ширина стерео Side (slev)', '1.00 = сток, 1.12–1.18 = чистая широкая сцена', 1.0, 1.5, 0.02, 2);

        const swLim = new Adw.SwitchRow({
            title: 'Каскад 4 — LSP Limiter Stereo (-1.0 dBTP, alr=0)',
            subtitle: 'Защита от клиппинга без сплющивания динамики и перегруза динамиков',
        });
        const spLimGin = spinFloat('Усиление перед лимитером (g_in)', 'Чистый запас динамиков (Hi-Fi 1.00 · плотный 1.10)', 0.80, 1.6, 0.02, 2);

        const spResample = spinFloat('Качество ресемплера PipeWire (resample.quality)', '10 = максимальное студийное качество', 4, 10, 1, 0);

        const rowSave = new Adw.ActionRow({
            title: 'Пресеты и применение цепочки',
            subtitle: '«Чистый Hi-Fi» (без песка >60%: HPF 90 / +1.8 / -2.4 / -1.5 / th 0.028 / lim 1.00) · «Плотный» (+2.8 / lim 1.10)',
        });
        const btnHifi = new Gtk.Button({label: 'Чистый Hi-Fi', valign: Gtk.Align.CENTER});
        const btnPunch = new Gtk.Button({label: 'Плотный', valign: Gtk.Align.CENTER});
        const btnApply = new Gtk.Button({label: 'Применить', valign: Gtk.Align.CENTER});
        btnApply.add_css_class('suggested-action');
        rowSave.add_suffix(btnHifi);
        rowSave.add_suffix(btnPunch);
        rowSave.add_suffix(btnApply);

        grpDyn.add(swDeess);
        grpDyn.add(spDeessTh);
        grpDyn.add(swStereo);
        grpDyn.add(spSlev);
        grpDyn.add(swLim);
        grpDyn.add(spLimGin);
        grpDyn.add(spResample);
        grpDyn.add(rowSave);
        page.add(grpDyn);

        const refresh = (syncInputs = false) => {
            if (closed) return;
            runAsync([DSP_BIN, 'get-params'], cancellable, (ok, out) => {
                if (closed) return;
                if (!ok || !out) {
                    rowState.subtitle = 'Нет данных PipeWire';
                    return;
                }
                try {
                    const d = JSON.parse(out);
                    rowState.subtitle = GLib.markup_escape_text(`DSP: ${d.dsp_on ? 'ВКЛ (студийный LV2)' : 'ВЫКЛ (байпас)'} · узел=${d.node_id ?? 'нет'} · порт=${d.port}`, -1);
                    rowSink.subtitle = d.sink_ok
                        ? GLib.markup_escape_text(`Встроенное аудио (${d.default_sink}) — корректно`, -1)
                        : GLib.markup_escape_text(`Сейчас выбрано: ${d.default_sink} (для чистого OSD лучше Встроенное аудио)`, -1);
                    btnFixSink.visible = !d.sink_ok;
                    if (syncInputs) {
                        const p = d.params ?? {};
                        spHpf.value = p.hpf_freq ?? 90;
                        spLow.value = p.low_gain ?? 1.8;
                        spBox.value = p.box_gain ?? -1.5;
                        spCone.value = p.cone_gain ?? -2.4;
                        spAir.value = p.air_gain ?? -1.5;
                        swDeess.active = Boolean(p.deess_enabled);
                        spDeessTh.value = p.deess_thresh ?? 0.028;
                        swStereo.active = Boolean(p.stereo_enabled);
                        spSlev.value = p.stereo_slev ?? 1.12;
                        swLim.active = Boolean(p.lim_enabled);
                        spLimGin.value = p.lim_gin ?? 1.00;
                        spResample.value = p.resample_quality ?? 10;
                    }
                } catch (_e) {}
            });
        };

        const pendingTimers = new Set();
        const delayedRefresh = (ms = 500, syncInputs = false) => {
            if (closed) return;
            const tid = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                pendingTimers.delete(tid);
                if (!closed) refresh(syncInputs);
                return GLib.SOURCE_REMOVE;
            });
            pendingTimers.add(tid);
        };
        window.connect('close-request', () => {
            closed = true;
            cancellable.cancel();
            for (const tid of pendingTimers) GLib.Source.remove(tid);
            pendingTimers.clear();
            return false;
        });

        btnRefresh.connect('clicked', () => refresh(true));
        btnFixSink.connect('clicked', () => {
            runAsync(['pactl', 'set-default-sink', ANALOG_SINK], cancellable, ok => {
                if (closed) return;
                toast(ok ? 'Возвращено «Встроенное аудио»' : 'Не удалось переключить вывод');
                delayedRefresh(350);
            });
        });
        btnOn.connect('clicked', () => {
            runAsync([DSP_BIN, 'on'], cancellable, ok => { if (closed) return; toast(ok ? 'DSP включён' : 'Ошибка DSP'); delayedRefresh(350); });
        });
        btnOff.connect('clicked', () => {
            runAsync([DSP_BIN, 'off'], cancellable, ok => { if (closed) return; toast(ok ? 'DSP в байпасе' : 'Ошибка DSP'); delayedRefresh(350); });
        });
        btnRestart.connect('clicked', () => {
            runAsync([DSP_BIN, 'restart'], cancellable, ok => { if (closed) return; toast(ok ? 'PipeWire перезапущен' : 'Ошибка перезапуска'); delayedRefresh(1200); });
        });
        btnHifi.connect('clicked', () => {
            spHpf.value = 90; spLow.value = 1.8; spBox.value = -1.5; spCone.value = -2.4; spAir.value = -1.5;
            swDeess.active = true; spDeessTh.value = 0.028; swStereo.active = true; spSlev.value = 1.12;
            swLim.active = true; spLimGin.value = 1.00; spResample.value = 10;
            toast('Выбран «Чистый Hi-Fi» — нажмите «Применить»');
        });
        btnPunch.connect('clicked', () => {
            spHpf.value = 90; spLow.value = 2.8; spBox.value = -1.6; spCone.value = -2.4; spAir.value = -1.2;
            swDeess.active = true; spDeessTh.value = 0.024; swStereo.active = true; spSlev.value = 1.18;
            swLim.active = true; spLimGin.value = 1.10; spResample.value = 10;
            toast('Выбран «Плотный» — нажмите «Применить»');
        });
        btnApply.connect('clicked', () => {
            const payload = JSON.stringify({
                hpf_freq: spHpf.value,
                low_gain: spLow.value,
                box_gain: spBox.value,
                cone_gain: spCone.value,
                air_gain: spAir.value,
                deess_enabled: swDeess.active,
                deess_thresh: spDeessTh.value,
                stereo_enabled: swStereo.active,
                stereo_slev: spSlev.value,
                lim_enabled: swLim.active,
                lim_gin: spLimGin.value,
                resample_quality: Math.round(spResample.value),
            });
            runAsync([DSP_BIN, 'set-params', payload], cancellable, (ok, _o, err) => {
                if (closed) return;
                toast(ok ? 'Параметры DSP сохранены и PipeWire перезапущен' : `Ошибка сохранения: ${err}`);
                delayedRefresh(1200, ok);
            });
        });

        refresh(true);
        window.add(page);
    }
}
