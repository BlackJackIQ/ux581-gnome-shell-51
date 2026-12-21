import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const HOME = GLib.get_home_dir();
const BIN_DIR = GLib.build_filenamev([HOME, '.local', 'bin']);
const APPS_DIR = GLib.build_filenamev([HOME, '.local', 'share', 'applications']);
const ENV_CONF = GLib.build_filenamev([HOME, '.config', 'environment.d', '10-gnome-optimus.conf']);

function sw(settings, key, title, subtitle = '') {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (ok) return new TextDecoder('utf-8').decode(bytes).trim();
    } catch (_e) {}
    return '';
}

function countSteamApps() {
    const names = [];
    try {
        const dir = Gio.File.new_for_path(APPS_DIR);
        if (!dir.query_exists(null)) return names;
        const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        try {
            let fi;
            while ((fi = en.next_file(null)) !== null) {
                const n = fi.get_name();
                if (!n.startsWith('steam_app_') || !n.endsWith('.desktop')) continue;
                const txt = readText(`${APPS_DIR}/${n}`);
                if (!txt.includes('X-UX581-Managed=true')) continue;
                const m = txt.match(/^Name=(.+)$/m);
                names.push(m ? m[1].trim() : n);
            }
        } finally {
            try { en.close(null); } catch (_e) {}
        }
    } catch (_e) {}
    return names;
}

export default class Ux581ShellPolishPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({
            title: 'Оболочка и приложения',
            icon_name: 'preferences-desktop-appearance-symbolic',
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

        // 1. Layout, panel & screenshots
        const grpKbd = new Adw.PreferencesGroup({title: 'Панель, раскладка и скриншоты'});
        grpKbd.add(sw(settings, 'clean-layout-names', 'Убирать «(США)» из названия раскладки'));
        grpKbd.add(sw(
            settings, 'english-screenshots-dir',
            'Сохранять скриншоты в Pictures/Screenshots',
            'Перенаправляет встроенный скриншотер GNOME из «Снимки экрана» в английскую папку Screenshots'
        ));
        grpKbd.add(sw(
            settings, 'hide-a11y-icon',
            'Скрывать иконку «Специальные возможности» в панели',
            'Убирает значок человечка в верхней панели даже при включённом масштабе шрифта'
        ));
        page.add(grpKbd);

        // 2. Quick Settings
        const grpQs = new Adw.PreferencesGroup({
            title: 'Шторка быстрых настроек (Quick Settings)',
            description: 'Изменения применяются на лету без перезахода в GNOME.',
        });
        grpQs.add(sw(settings, 'qs-filter-enabled', 'Включить фильтр тайлов шторки'));
        grpQs.add(sw(settings, 'qs-show-wifi', 'Wi-Fi'));
        grpQs.add(sw(settings, 'qs-show-bluetooth', 'Bluetooth'));
        grpQs.add(sw(settings, 'qs-show-keyboard', 'Подсветка клавиатуры'));
        grpQs.add(sw(settings, 'qs-show-power', 'Режим питания'));
        grpQs.add(sw(settings, 'qs-show-dark-style', 'Тёмный стиль'));
        grpQs.add(sw(settings, 'qs-show-night-light', 'Ночной свет'));
        grpQs.add(sw(settings, 'qs-show-airplane', 'Режим в самолёте'));
        grpQs.add(sw(settings, 'qs-show-dnd', 'Не беспокоить'));
        grpQs.add(sw(settings, 'qs-show-others', 'Показывать прочие тайлы', 'VPN, проводная сеть и дополнительные системные кнопки'));
        page.add(grpQs);

        // 3. Steam launchers & icons
        const grpSteam = new Adw.PreferencesGroup({title: 'Ярлыки и иконки игр Steam'});
        grpSteam.add(sw(
            settings, 'auto-sync-steam-apps',
            'Автосинк ярлыков и скруглённых иконок Steam',
            'Отслеживает библиотеку Steam и генерирует чистые .desktop-ярлыки со скруглённой иконкой'
        ));
        const rowSteamState = new Adw.ActionRow({title: 'Синхронизированные игры', subtitle: 'Чтение…'});
        const btnSync = new Gtk.Button({label: 'Синхронизировать', valign: Gtk.Align.CENTER});
        const refreshSteam = () => {
            const games = countSteamApps();
            rowSteamState.subtitle = esc(games.length > 0
                ? `${games.length}: ${games.join(', ')}`
                : 'Установленных игр Steam пока нет');
        };
        btnSync.connect('clicked', () => {
            try {
                const p = Gio.Subprocess.new([`${BIN_DIR}/ux581-steam-apps-sync`], Gio.SubprocessFlags.NONE);
                p.wait_async(cancellable, (proc, res) => {
                    if (closed || cancellable.is_cancelled()) return;
                    try {
                        proc.wait_finish(res);
                        if (proc.get_successful()) {
                            toast('Ярлыки Steam обновлены');
                            refreshSteam();
                        } else {
                            toast('Ошибка синхронизации ярлыков Steam');
                        }
                    } catch (_e) {
                        if (!closed) toast('Ошибка синхронизации ярлыков Steam');
                    }
                });
            } catch (_e) {
                toast('Ошибка запуска ux581-steam-apps-sync');
            }
        });
        rowSteamState.add_suffix(btnSync);
        grpSteam.add(rowSteamState);
        page.add(grpSteam);

        // 4. Desktop & app tweaks inspector
        const grpInsp = new Adw.PreferencesGroup({
            title: 'Инспектор настроек GNOME и приложений',
            description: 'Прозрачный просмотр пользовательских твиков рабочего стола.',
        });
        const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        const mediaKeys = new Gio.Settings({schema_id: 'org.gnome.settings-daemon.plugins.media-keys'});
        const folders = new Gio.Settings({schema_id: 'org.gnome.desktop.app-folders'});

        const swTiling = new Adw.SwitchRow({
            title: 'Штатный тайлинг краёв GNOME (edge-tiling)',
            subtitle: 'Прилипание окон к краям без сторонних попапов',
        });
        mutter.bind('edge-tiling', swTiling, 'active', Gio.SettingsBindFlags.DEFAULT);
        grpInsp.add(swTiling);

        const rowLock = new Adw.ActionRow({
            title: 'Блокировка экрана (Fn+F9)',
            subtitle: esc(`Сочетание: ${mediaKeys.get_strv('screensaver').join(', ') || 'не задано'}`),
        });
        const folderLabels = {Utilities: 'Служебные', System: 'Системные', Technical: 'Технические'};
        const folderNames = folders.get_strv('folder-children').map(f => folderLabels[f] ?? f);
        let hiddenCount = 0;
        try {
            const dir = Gio.File.new_for_path(APPS_DIR);
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            try {
                let fi;
                while ((fi = en.next_file(null)) !== null) {
                    const n = fi.get_name();
                    if (n.endsWith('.desktop') && readText(`${APPS_DIR}/${n}`).includes('NoDisplay=true'))
                        hiddenCount++;
                }
            } finally {
                try { en.close(null); } catch (_e) {}
            }
        } catch (_e) {}
        const rowFolders = new Adw.ActionRow({
            title: 'Папки меню приложений',
            subtitle: esc(`${folderNames.join(' · ') || 'нет папок'}${hiddenCount > 0 ? ` · скрыто тех. утилит: ${hiddenCount}` : ''}`),
        });

        // Zen Twilight status
        const zenPol = readText('/opt/zen-twilight-bin/distribution/policies.json')
            || readText('/opt/zen-browser-bin/distribution/policies.json');
        const zenDesk = readText(`${APPS_DIR}/zen-twilight.desktop`);
        const zenRu = GLib.file_test('/usr/local/share/ux581/zen-settings-ru.ftl', GLib.FileTest.EXISTS);
        const zenKind = GLib.file_test('/opt/zen-twilight-bin/zen-bin', GLib.FileTest.EXISTS) ? 'Zen Twilight' : 'Zen Browser';
        const rowZen = new Adw.ActionRow({
            title: zenKind,
            subtitle: esc(
                `VA-API: ${zenPol.includes('vaapi') ? 'вкл' : 'нет'} · RAM-кэш: ${zenPol.includes('524288') ? '512 МиБ' : 'сток'} · EPP boost: ${zenDesk.includes('ux581-zen-run') ? 'performance' : 'нет'} · RU панель: ${zenRu ? 'да' : 'нет'}`
            ),
        });

        // Prism Launcher status
        const prismCfg = readText(`${HOME}/.local/share/PrismLauncher/prismlauncher.cfg`);
        const pLang = (prismCfg.match(/^Language=(.+)$/m) || [])[1] ?? 'по умолчанию';
        const pMem = (prismCfg.match(/^MaxMemAlloc=(\d+)$/m) || [])[1] ?? '?';
        const pWrapRaw = (prismCfg.match(/^WrapperCommand=(.+)$/m) || [])[1] ?? 'нет';
        const pWrap = pWrapRaw.replace(/^"|"$/g, '');
        let prismInstances = 0;
        try {
            const pdir = Gio.File.new_for_path(`${HOME}/.local/share/PrismLauncher/instances`);
            if (pdir.query_exists(null)) {
                const en = pdir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
                try {
                    let fi;
                    while ((fi = en.next_file(null)) !== null) {
                        if (fi.get_file_type() === Gio.FileType.DIRECTORY) prismInstances++;
                    }
                } finally {
                    try { en.close(null); } catch (_e) {}
                }
            }
        } catch (_e) {}
        const rowPrism = new Adw.ActionRow({
            title: 'Prism Launcher (Minecraft)',
            subtitle: esc(`Язык: ${pLang} · ОЗУ: ${pMem} МиБ · Обёртка: ${pWrap} · Сборок: ${prismInstances}`),
        });

        // Discord (Vesktop) status
        const vDesk = readText(`${APPS_DIR}/vesktop.desktop`);
        let vBranch = 'stable';
        try {
            vBranch = JSON.parse(readText(`${HOME}/.config/vesktop/settings.json`)).discordBranch ?? 'stable';
        } catch (_e) {}
        const rowDiscord = new Adw.ActionRow({
            title: 'Discord (Vesktop)',
            subtitle: esc(`Ветка: ${vBranch} · Intel iHD VA-API: ${vDesk.includes('LIBVA_DRIVER_NAME=iHD') ? 'да (без пробуждения RTX)' : 'нет'}`),
        });

        const tgTxt = readText(`${APPS_DIR}/org.telegram.desktop.desktop`);
        const rowTg = new Adw.ActionRow({
            title: 'Telegram Wayland HiDPI',
            subtitle: tgTxt.includes('QT_QPA_PLATFORM=wayland')
                ? 'Активен (Wayland + VA-API iHD, целый DevicePixelRatio=2 без 1px-обрезки)'
                : 'Стандартный ярлык без переопределения',
        });
        const envLines = readText(ENV_CONF).split('\n').filter(Boolean);
        const rowEnv = new Adw.ActionRow({
            title: 'Переменные сессии (10-gnome-optimus.conf)',
            subtitle: esc(envLines.join(' · ') || 'файл не найден'),
        });
        grpInsp.add(rowLock);
        grpInsp.add(rowFolders);
        grpInsp.add(rowZen);
        grpInsp.add(rowPrism);
        grpInsp.add(rowDiscord);
        grpInsp.add(rowTg);
        grpInsp.add(rowEnv);
        page.add(grpInsp);

        refreshSteam();
        window.add(page);
    }
}
