import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const HOME = GLib.get_home_dir();
const BIN_DIR = GLib.build_filenamev([HOME, '.local', 'bin']);
const ANALOG_SINK = 'alsa_output.pci-0000_00_1f.3.analog-stereo';

const AUDIO_IFACE = `<node>
  <interface name="org.ux581.Audio">
    <method name="SetAudioDsp">
      <arg type="b" direction="in" name="enabled"/>
    </method>
  </interface>
</node>`;

export default class Ux581AudioExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._settingsSigs = [];
        this._pactlProc = null;
        this._pactlCancel = null;
        this._portCheckCancel = null;
        this._pactlRetryId = 0;
        this._portCheckId = 0;
        this._lastPort = null;
        // Переживает disable()/enable(): байпас из-за наушников включили мы, нам его и снимать
        this._jackBypass = Boolean(this._jackBypass);

        this._dbus = Gio.DBusExportedObject.wrapJSObject(AUDIO_IFACE, this);
        this._dbus.export(Gio.DBus.session, '/org/ux581/Audio');

        if (this._settings.get_boolean('auto-audio-dsp-jack'))
            this._startAudioJackWatch();

        this._settingsSigs.push(this._settings.connect('changed::auto-audio-dsp-jack', () => {
            if (this._settings.get_boolean('auto-audio-dsp-jack'))
                this._startAudioJackWatch();
            else
                this._stopAudioJackWatch();
        }));
    }

    disable() {
        for (const id of this._settingsSigs) {
            try { this._settings.disconnect(id); } catch (_e) {}
        }
        this._settingsSigs = [];
        this._stopAudioJackWatch();
        this._dbus?.unexport();
        this._dbus = null;
        this._settings = null;
    }

    SetAudioDsp(enabled) {
        try {
            Gio.Subprocess.new(
                [`${BIN_DIR}/ux581-audio-dsp`, enabled ? 'on' : 'off'],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE
            );
        } catch (_e) {}
    }

    _spawnPactl(args) {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
        });
        launcher.setenv('LC_ALL', 'C', true);
        return launcher.spawnv(['pactl', ...args]);
    }

    _checkActiveAudioPort() {
        if (!this._settings?.get_boolean('auto-audio-dsp-jack')) return;
        if (this._portCheckCancel) {
            this._portCheckCancel.cancel();
            this._portCheckCancel = null;
        }
        const cancel = new Gio.Cancellable();
        this._portCheckCancel = cancel;
        try {
            const p = this._spawnPactl(['list', 'sinks']);
            p.communicate_utf8_async(null, cancel, (proc, res) => {
                if (cancel.is_cancelled()) return;
                try {
                    const [, out] = proc.communicate_utf8_finish(res);
                    if (!this._settings || !this._settings.get_boolean('auto-audio-dsp-jack')) return;
                    if (!out) return;
                    let inSink = false;
                    let port = null;
                    for (const line of out.split('\n')) {
                        const s = line.trim();
                        if (s.startsWith('Name:')) inSink = (s.slice(5).trim() === ANALOG_SINK);
                        else if (inSink && s.startsWith('Active Port:')) {
                            port = s.slice(12).trim();
                            break;
                        }
                    }
                    if (port && port !== this._lastPort) {
                        const firstRead = this._lastPort === null;
                        this._lastPort = port;
                        if (port.includes('headphones')) {
                            this._jackBypass = true;
                            this.SetAudioDsp(false);
                        } else if (!firstRead || this._jackBypass) {
                            this._jackBypass = false;
                            this.SetAudioDsp(true);
                        }
                    }
                } catch (_e) {}
            });
        } catch (_e) {}
    }

    _schedulePactlReconnect() {
        if (this._pactlRetryId || !this._settings?.get_boolean('auto-audio-dsp-jack')) return;
        this._pactlRetryId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            this._pactlRetryId = 0;
            if (this._settings?.get_boolean('auto-audio-dsp-jack')) {
                this._lastPort = null;
                this._startAudioJackWatch();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _startAudioJackWatch() {
        this._stopAudioJackWatch();
        this._checkActiveAudioPort();
        try {
            const cancel = new Gio.Cancellable();
            this._pactlCancel = cancel;
            this._pactlProc = this._spawnPactl(['subscribe']);
            const stream = new Gio.DataInputStream({
                base_stream: this._pactlProc.get_stdout_pipe(),
                close_base_stream: true,
            });
            const readNext = () => {
                stream.read_line_async(GLib.PRIORITY_DEFAULT, cancel, (s, res) => {
                    if (cancel.is_cancelled()) return;
                    try {
                        const [bytes] = s.read_line_finish(res);
                        if (bytes === null) {
                            try { s.close(null); } catch (_e) {}
                            if (this._pactlProc) {
                                try { this._pactlProc.force_exit(); } catch (_e) {}
                                this._pactlProc = null;
                            }
                            this._schedulePactlReconnect();
                            return;
                        }
                        const ln = new TextDecoder('utf-8').decode(bytes);
                        if ((ln.includes('on card') || ln.includes('on sink')) && !this._portCheckId) {
                            this._portCheckId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                                this._portCheckId = 0;
                                this._checkActiveAudioPort();
                                return GLib.SOURCE_REMOVE;
                            });
                        }
                        readNext();
                    } catch (_e) {
                        try { s.close(null); } catch (_e2) {}
                        if (!cancel.is_cancelled()) {
                            if (this._pactlProc) {
                                try { this._pactlProc.force_exit(); } catch (_e2) {}
                                this._pactlProc = null;
                            }
                            this._schedulePactlReconnect();
                        }
                    }
                });
            };
            readNext();
        } catch (_e) {
            this._schedulePactlReconnect();
        }
    }

    _stopAudioJackWatch() {
        if (this._portCheckId) {
            GLib.Source.remove(this._portCheckId);
            this._portCheckId = 0;
        }
        if (this._pactlRetryId) {
            GLib.Source.remove(this._pactlRetryId);
            this._pactlRetryId = 0;
        }
        if (this._portCheckCancel) {
            this._portCheckCancel.cancel();
            this._portCheckCancel = null;
        }
        if (this._pactlCancel) {
            this._pactlCancel.cancel();
            this._pactlCancel = null;
        }
        if (this._pactlProc) {
            try { this._pactlProc.force_exit(); } catch (_e) {}
            this._pactlProc = null;
        }
    }
}
