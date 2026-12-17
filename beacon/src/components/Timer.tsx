import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Play, Pause, RotateCcw, Flag, X, Plus, Volume2, BellOff } from 'lucide-react';
import { releaseNightWake, requestNightWake } from '../display/night-wake';
import { useTranslation } from '../i18n';
import type { TranslationKey } from '../i18n/translations/en';

const PRESETS = [
  { label: '1m', seconds: 60 },
  { label: '5m', seconds: 300 },
  { label: '10m', seconds: 600 },
  { label: '15m', seconds: 900 },
  { label: '30m', seconds: 1800 },
  { label: '1h', seconds: 3600 },
];

type TimerMode = 'stopwatch' | 'timers';

type SoundName = 'beep' | 'chime' | 'alarm' | 'kitchen' | 'gentle';

const SOUND_OPTIONS: { key: SoundName; labelKey: TranslationKey }[] = [
  { key: 'chime', labelKey: 'timer.soundChime' },
  { key: 'beep', labelKey: 'timer.soundBeep' },
  { key: 'alarm', labelKey: 'timer.soundAlarm' },
  { key: 'kitchen', labelKey: 'timer.soundKitchen' },
  { key: 'gentle', labelKey: 'timer.soundGentle' },
];

const STORAGE_KEY = 'beacon-timer-sound';

function getStoredSound(): SoundName {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v && SOUND_OPTIONS.some((o) => o.key === v)) return v as SoundName;
  } catch { /* ignore */ }
  return 'chime';
}

/** Play a single instance of the chosen sound. Returns the AudioContext so it can be closed. */
function playSoundOnce(sound: SoundName): AudioContext | null {
  try {
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    gain.connect(ctx.destination);

    const now = ctx.currentTime;

    if (sound === 'beep') {
      // 880Hz sine wave, 3 short beeps
      const osc = ctx.createOscillator();
      osc.connect(gain);
      osc.frequency.value = 880;
      osc.type = 'sine';
      gain.gain.value = 0.3;
      gain.gain.setValueAtTime(0.3, now);
      gain.gain.setValueAtTime(0, now + 0.15);
      gain.gain.setValueAtTime(0.3, now + 0.25);
      gain.gain.setValueAtTime(0, now + 0.4);
      gain.gain.setValueAtTime(0.3, now + 0.5);
      gain.gain.setValueAtTime(0, now + 0.65);
      osc.start(now);
      osc.stop(now + 0.7);
    } else if (sound === 'chime') {
      // Descending tones: C5 (523), G4 (392), E4 (330)
      const freqs = [523, 392, 330];
      freqs.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.connect(g);
        g.connect(ctx.destination);
        osc.frequency.value = freq;
        osc.type = 'sine';
        const t = now + i * 0.3;
        g.gain.setValueAtTime(0.25, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
        osc.start(t);
        osc.stop(t + 0.45);
      });
    } else if (sound === 'alarm') {
      // Alternating 600Hz/900Hz, urgent
      const osc = ctx.createOscillator();
      osc.connect(gain);
      osc.type = 'square';
      gain.gain.value = 0.2;
      for (let i = 0; i < 6; i++) {
        const t = now + i * 0.15;
        osc.frequency.setValueAtTime(i % 2 === 0 ? 600 : 900, t);
      }
      osc.start(now);
      osc.stop(now + 0.9);
    } else if (sound === 'kitchen') {
      // Rapid high-pitched beeps at 1200Hz
      const osc = ctx.createOscillator();
      osc.connect(gain);
      osc.frequency.value = 1200;
      osc.type = 'sine';
      for (let i = 0; i < 5; i++) {
        const t = now + i * 0.12;
        gain.gain.setValueAtTime(0.3, t);
        gain.gain.setValueAtTime(0, t + 0.06);
      }
      osc.start(now);
      osc.stop(now + 0.65);
    } else if (sound === 'gentle') {
      // Soft low tone 440Hz with slow fade
      const osc = ctx.createOscillator();
      osc.connect(gain);
      osc.frequency.value = 440;
      osc.type = 'sine';
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.5);
      osc.start(now);
      osc.stop(now + 1.6);
    }

    // Auto-close after 2s to free resources
    setTimeout(() => { try { ctx.close(); } catch { /* */ } }, 2000);
    return ctx;
  } catch {
    return null;
  }
}

interface TimerProps {
  compact?: boolean;
  active?: boolean;
  onRunningChange?: (running: boolean) => void;
}

interface TimerInstance {
  id: string;
  name: string;
  totalMs: number;
  startedAt: number;
  pausedElapsed: number;
  running: boolean;
  finished: boolean;
}

interface StopwatchState {
  running: boolean;
  startedAt: number;
  elapsed: number;
  laps: number[];
}

const TIMERS_STORAGE_KEY = 'beacon-timers';
const EMPTY_STOPWATCH: StopwatchState = { running: false, startedAt: 0, elapsed: 0, laps: [] };

function getStoredState(): { timers: TimerInstance[]; stopwatch: StopwatchState } {
  try {
    const stored = JSON.parse(localStorage.getItem(TIMERS_STORAGE_KEY) || '{}');
    const timers = Array.isArray(stored.timers) ? stored.timers.filter((timer: TimerInstance) =>
      timer && typeof timer.id === 'string' && typeof timer.name === 'string' &&
      Number.isFinite(timer.totalMs) && timer.totalMs > 0 &&
      Number.isFinite(timer.startedAt) && Number.isFinite(timer.pausedElapsed) &&
      typeof timer.running === 'boolean' && typeof timer.finished === 'boolean',
    ) : [];
    const sw = stored.stopwatch;
    const stopwatch = sw && typeof sw.running === 'boolean' && Number.isFinite(sw.startedAt) &&
      Number.isFinite(sw.elapsed) && Array.isArray(sw.laps) && sw.laps.every(Number.isFinite)
      ? sw : EMPTY_STOPWATCH;
    return { timers, stopwatch };
  } catch {
    return { timers: [], stopwatch: EMPTY_STOPWATCH };
  }
}

function formatTime(totalMs: number): string {
  const totalSec = Math.max(0, Math.floor(totalMs / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;

  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

let nextTimerId = 1;

export function Timer({ compact = false, active = true, onRunningChange }: TimerProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<TimerMode>('timers');
  const [sound, setSound] = useState<SoundName>(getStoredSound);
  const [stored] = useState(getStoredState);

  // --- Multi-timer state ---
  const [timers, setTimers] = useState<TimerInstance[]>(stored.timers);
  const [newName, setNewName] = useState('');
  const [selectedPreset, setSelectedPreset] = useState<number | null>(300);
  const [duration, setDuration] = useState({ hours: '0', minutes: '5', seconds: '0' });
  const nightWakeIds = useRef<Set<string>>(new Set());
  const finishedKey = timers.filter((timer) => timer.finished).map((timer) => timer.id).join('\0');
  const [stopwatch, setStopwatch] = useState<StopwatchState>(stored.stopwatch);
  const [now, setNow] = useState(Date.now);
  const hasRunningTimers = timers.some((timer) => timer.running && !timer.finished);
  const durationParts = [duration.hours, duration.minutes, duration.seconds];
  const totalSeconds = Number(duration.hours || 0) * 3600 +
    Number(duration.minutes || 0) * 60 + Number(duration.seconds || 0);
  const totalMs = totalSeconds * 1000;
  const validDuration = durationParts.every((part) => part === '' || /^\d+$/.test(part)) &&
    Number.isSafeInteger(totalMs) && totalMs > 0 && totalMs <= Number.MAX_SAFE_INTEGER - Date.now();

  useEffect(() => {
    onRunningChange?.(hasRunningTimers);
  }, [hasRunningTimers, onRunningChange]);

  useEffect(() => {
    try { localStorage.setItem(TIMERS_STORAGE_KEY, JSON.stringify({ timers, stopwatch })); } catch { /* ignore */ }
  }, [timers, stopwatch]);

  // A finished timer is an alarm: lift night mode until it is dismissed.
  useEffect(() => {
    const held = nightWakeIds.current;
    return () => {
      for (const id of held) releaseNightWake(`timer:${id}`);
      held.clear();
    };
  }, []);

  useEffect(() => {
    const current = new Set(finishedKey ? finishedKey.split('\0') : []);
    for (const id of current) {
      if (nightWakeIds.current.has(id)) continue;
      nightWakeIds.current.add(id);
      requestNightWake(`timer:${id}`);
    }
    for (const id of nightWakeIds.current) {
      if (current.has(id)) continue;
      nightWakeIds.current.delete(id);
      releaseNightWake(`timer:${id}`);
    }
  }, [finishedKey]);

  // Track looping beep intervals per timer id
  const loopIntervalsRef = useRef<Map<string, ReturnType<typeof setInterval>>>(new Map());

  // Persist sound choice
  const changeSound = useCallback((s: SoundName) => {
    setSound(s);
    try { localStorage.setItem(STORAGE_KEY, s); } catch { /* */ }
  }, []);

  // Start looping beep for a timer
  const startBeepLoop = useCallback((timerId: string, soundName: SoundName) => {
    // Play immediately
    playSoundOnce(soundName);
    // Then repeat every 2.5 seconds
    const interval = setInterval(() => {
      playSoundOnce(soundName);
    }, 2500);
    loopIntervalsRef.current.set(timerId, interval);
  }, []);

  // Stop looping beep for a timer
  const stopBeepLoop = useCallback((timerId: string) => {
    const interval = loopIntervalsRef.current.get(timerId);
    if (interval) {
      clearInterval(interval);
      loopIntervalsRef.current.delete(timerId);
    }
  }, []);

  useEffect(() => {
    const finished = new Set(finishedKey ? finishedKey.split('\0') : []);
    for (const id of loopIntervalsRef.current.keys()) {
      if (!finished.has(id)) stopBeepLoop(id);
    }
    for (const id of finished) {
      if (!loopIntervalsRef.current.has(id)) startBeepLoop(id, sound);
    }
  }, [finishedKey, sound, startBeepLoop, stopBeepLoop]);

  useEffect(() => {
    return () => {
      loopIntervalsRef.current.forEach((interval) => clearInterval(interval));
      loopIntervalsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!stopwatch.running && !timers.some((timer) => timer.running && !timer.finished)) return;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      setTimers((prev) => {
        if (!prev.some((timer) => timer.running && !timer.finished &&
          timer.pausedElapsed + current - timer.startedAt >= timer.totalMs)) return prev;
        return prev.map((timer) => timer.running && !timer.finished &&
          timer.pausedElapsed + current - timer.startedAt >= timer.totalMs
          ? { ...timer, running: false, finished: true, pausedElapsed: timer.totalMs }
          : timer);
      });
    };
    tick();
    const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [timers, stopwatch.running]);

  // Compute remaining time for display
  function getRemaining(t: TimerInstance): number {
    if (t.finished) return 0;
    const elapsed = t.running
      ? t.pausedElapsed + (now - t.startedAt)
      : t.pausedElapsed;
    return Math.max(0, t.totalMs - elapsed);
  }

  const addTimer = useCallback(() => {
    if (!validDuration) return;
    const name = newName.trim() || `Timer ${nextTimerId}`;
    const startedAt = Date.now();
    let id: string;
    do { id = `t-${nextTimerId++}-${startedAt}`; } while (timers.some((timer) => timer.id === id));
    const t: TimerInstance = {
      id,
      name,
      totalMs,
      startedAt,
      pausedElapsed: 0,
      running: true,
      finished: false,
    };
    setTimers((prev) => [...prev, t]);
    setNewName('');
  }, [newName, totalMs, validDuration, timers]);

  const pauseTimer = useCallback((id: string) => {
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id || !t.running) return t;
        const elapsed = t.pausedElapsed + (Date.now() - t.startedAt);
        return { ...t, running: false, pausedElapsed: elapsed };
      }),
    );
  }, []);

  const resumeTimer = useCallback((id: string) => {
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id || t.running || t.finished) return t;
        return { ...t, running: true, startedAt: Date.now() };
      }),
    );
  }, []);

  const dismissTimer = useCallback((id: string) => {
    stopBeepLoop(id);
    setTimers((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        // Reset to initial state so user can restart or just sees it stopped
        return { ...t, finished: false, running: false, pausedElapsed: 0 };
      }),
    );
  }, [stopBeepLoop]);

  const cancelTimer = useCallback((id: string) => {
    stopBeepLoop(id);
    setTimers((prev) => prev.filter((t) => t.id !== id));
  }, [stopBeepLoop]);

  // --- Stopwatch logic ---
  const swRunning = stopwatch.running;
  const swElapsed = stopwatch.elapsed + (swRunning ? now - stopwatch.startedAt : 0);
  const laps = stopwatch.laps;
  const swStart = useCallback(() => {
    const startedAt = Date.now();
    setNow(startedAt);
    setStopwatch((prev) => ({ ...prev, running: true, startedAt }));
  }, []);
  const swPause = useCallback(() => {
    setStopwatch((prev) => ({ ...prev, running: false, elapsed: prev.elapsed + Date.now() - prev.startedAt }));
  }, []);
  const swReset = useCallback(() => setStopwatch(EMPTY_STOPWATCH), []);
  const swLap = useCallback(() => {
    setStopwatch((prev) => prev.running
      ? { ...prev, laps: [...prev.laps, prev.elapsed + Date.now() - prev.startedAt] }
      : prev);
  }, []);

  return (
    <>
    {(!active || mode !== 'timers') && timers.some((timer) => timer.finished) && createPortal(
      <div className="timer-alert" role="alert">
        {timers.filter((timer) => timer.finished).map((timer) => (
          <div className="timer-alert-item" key={timer.id}>
            <span>{t('timer.finished', { name: timer.name })}</span>
            <button type="button" className="timer-btn timer-btn--dismiss timer-btn--sm"
              onClick={() => dismissTimer(timer.id)} title={t('timer.dismissAlarm')}
              aria-label={`${t('timer.dismissAlarm')}: ${timer.name}`}>
              <BellOff size={14} />
            </button>
          </div>
        ))}
      </div>,
      document.body,
    )}
    <div hidden={!active} style={active ? { display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', padding: 24 } : undefined}>
    <div className={`timer ${compact ? 'timer--compact' : ''}`}>
      {/* Mode switcher */}
      <div className="timer-modes">
        <button
          type="button"
          className={`timer-mode-btn ${mode === 'timers' ? 'timer-mode-btn--active' : ''}`}
          onClick={() => setMode('timers')}
        >
          {t('timer.modeTimers')}
        </button>
        <button
          type="button"
          className={`timer-mode-btn ${mode === 'stopwatch' ? 'timer-mode-btn--active' : ''}`}
          onClick={() => setMode('stopwatch')}
        >
          {t('timer.modeStopwatch')}
        </button>
      </div>

      {mode === 'timers' && (
        <>
          {/* Sound picker */}
          <div className="timer-sound-picker">
            <Volume2 size={14} className="timer-sound-icon" />
            {SOUND_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={`timer-sound-btn ${sound === opt.key ? 'timer-sound-btn--active' : ''}`}
                onClick={() => {
                  changeSound(opt.key);
                  playSoundOnce(opt.key);
                }}
                title={t('timer.previewSound', { name: t(opt.labelKey) })}
              >
                {t(opt.labelKey)}
              </button>
            ))}
          </div>

          {/* Add Timer section */}
          <div className="timer-add-section">
            <input
              type="text"
              className="timer-name-input"
              placeholder={t('timer.namePlaceholder')}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') addTimer(); }}
            />
            <div className="timer-presets">
              {PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={`timer-preset ${selectedPreset === p.seconds ? 'timer-preset--active' : ''}`}
                  onClick={() => {
                    setSelectedPreset(p.seconds);
                    setDuration({
                      hours: String(Math.floor(p.seconds / 3600)),
                      minutes: String(Math.floor((p.seconds % 3600) / 60)),
                      seconds: String(p.seconds % 60),
                    });
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="timer-duration">
              {(['hours', 'minutes', 'seconds'] as const).map((unit) => (
                <label key={unit} className="timer-duration-field">
                  <span>{t(`timer.${unit}`)}</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={duration[unit]}
                    onChange={(event) => {
                      setDuration((prev) => ({ ...prev, [unit]: event.target.value }));
                      setSelectedPreset(null);
                    }}
                    onKeyDown={(event) => { if (event.key === 'Enter') addTimer(); }}
                  />
                </label>
              ))}
            </div>
            <button
              type="button"
              className="timer-btn timer-btn--play timer-start-btn"
              onClick={addTimer}
              title={t('timer.startTimer')}
              disabled={!validDuration}
            >
              <Plus size={compact ? 14 : 16} />
              <span>{t('timer.start')}</span>
            </button>
          </div>

          {/* Active timers list */}
          {timers.length > 0 && (
            <div className="timer-list">
              {timers.map((timerItem) => {
                const remaining = getRemaining(timerItem);
                return (
                  <div
                    key={timerItem.id}
                    className={`timer-card ${timerItem.finished ? 'timer-card--finished' : ''}`}
                  >
                    <div className="timer-card-name">{timerItem.name}</div>
                    <div className={`timer-card-time ${timerItem.finished ? 'timer-display--finished' : ''}`}>
                      {formatTime(remaining)}
                    </div>
                    <div className="timer-card-controls">
                      {timerItem.finished && (
                        <button
                          type="button"
                          className="timer-btn timer-btn--dismiss timer-btn--sm"
                          onClick={() => dismissTimer(timerItem.id)}
                          title={t('timer.dismissAlarm')}
                        >
                          <BellOff size={14} />
                        </button>
                      )}
                      {!timerItem.finished && (
                        timerItem.running ? (
                          <button
                            type="button"
                            className="timer-btn timer-btn--pause timer-btn--sm"
                            onClick={() => pauseTimer(timerItem.id)}
                            title={t('timer.pause')}
                          >
                            <Pause size={14} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="timer-btn timer-btn--play timer-btn--sm"
                            onClick={() => resumeTimer(timerItem.id)}
                            title={t('timer.resume')}
                          >
                            <Play size={14} />
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        className="timer-btn timer-btn--sm"
                        onClick={() => cancelTimer(timerItem.id)}
                        title={t('timer.remove')}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {mode === 'stopwatch' && (
        <>
          <div className="timer-display">
            {formatTime(swElapsed)}
          </div>

          <div className="timer-controls">
            {!swRunning ? (
              <button
                type="button"
                className="timer-btn timer-btn--play"
                onClick={swStart}
                title={t('timer.start')}
              >
                <Play size={compact ? 16 : 20} />
              </button>
            ) : (
              <button
                type="button"
                className="timer-btn timer-btn--pause"
                onClick={swPause}
                title={t('timer.pause')}
              >
                <Pause size={compact ? 16 : 20} />
              </button>
            )}

            {swRunning && (
              <button
                type="button"
                className="timer-btn"
                onClick={swLap}
                title={t('timer.lap')}
              >
                <Flag size={compact ? 16 : 20} />
              </button>
            )}

            {(swElapsed > 0) && (
              <button
                type="button"
                className="timer-btn"
                onClick={swReset}
                title={t('timer.reset')}
              >
                <RotateCcw size={compact ? 16 : 20} />
              </button>
            )}
          </div>

          {!compact && laps.length > 0 && (
            <div className="timer-laps">
              {laps.map((lap, i) => (
                <div key={i} className="timer-lap">
                  <span className="timer-lap-label">{t('timer.lapN', { n: i + 1 })}</span>
                  <span className="timer-lap-time">{formatTime(lap)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
    </div>
    </>
  );
}
