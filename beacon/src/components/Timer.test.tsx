import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Timer } from './Timer';
import { Sidebar } from './Sidebar';
import { useState } from 'react';

const audio = vi.hoisted(() => ({ frequencies: [] as number[] }));

vi.mock('../display/night-wake', () => ({
  requestNightWake: vi.fn(),
  releaseNightWake: vi.fn(),
}));

describe('Timer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    audio.frequencies = [];
    vi.stubGlobal('AudioContext', class {
      currentTime = 0;
      destination = {};
      createGain() {
        return { connect: vi.fn(), gain: { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } };
      }
      createOscillator() {
        const frequency = { value: 0, setValueAtTime: vi.fn() };
        return {
          connect: vi.fn(), frequency, type: '', start: () => audio.frequencies.push(frequency.value), stop: vi.fn(),
        };
      }
      close() {}
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function advance(ms: number) {
    act(() => { vi.advanceTimersByTime(ms); });
  }

  function startTimer(name: string) {
    fireEvent.change(screen.getByPlaceholderText('Timer name (optional)'), { target: { value: name } });
    fireEvent.click(screen.getByText('1m'));
    fireEvent.click(screen.getByTitle('Start timer'));
  }

  it('restores running and paused countdowns with their remaining time', () => {
    const view = render(<Timer />);
    startTimer('Tea');
    advance(10_000);
    fireEvent.click(screen.getByTitle('Pause'));
    advance(20_000);
    expect(screen.getByText('00:50')).toBeInTheDocument();
    view.unmount();
    vi.setSystemTime(Date.now() + 30_000);
    const restored = render(<Timer />);
    expect(screen.getByText('00:50')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Resume'));
    advance(10_000);
    restored.unmount();
    vi.setSystemTime(Date.now() + 10_000);
    render(<Timer />);
    expect(screen.getByText('00:30')).toBeInTheDocument();
  });

  it('rings and displays independently dismissible alarms away from the timer view', () => {
    localStorage.setItem('beacon-timer-sound', 'beep');
    const view = render(<Timer />);
    startTimer('Tea');
    startTimer('Dinner');
    view.rerender(<Timer active={false} />);
    advance(60_000);
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Tea has finished')).toBeInTheDocument();
    expect(within(alert).getByText('Dinner has finished')).toBeInTheDocument();
    expect(audio.frequencies).toContain(880);
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss alarm: Tea' }));
    expect(within(alert).queryByText('Tea has finished')).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss alarm: Dinner' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    view.rerender(<Timer />);
    expect(screen.getAllByTitle('Resume')).toHaveLength(2);
  });

  it('detects expiration during a reload and keeps the alarm until dismissed', () => {
    const view = render(<Timer />);
    startTimer('Tea');
    view.unmount();
    vi.setSystemTime(Date.now() + 70_000);
    const restored = render(<Timer active={false} />);
    expect(screen.getByText('Tea has finished')).toBeInTheDocument();
    expect(audio.frequencies.length).toBeGreaterThan(0);
    restored.unmount();
    render(<Timer active={false} />);
    expect(screen.getByText('Tea has finished')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss alarm: Tea' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('restores the stopwatch and laps, including time elapsed during reload', () => {
    const view = render(<Timer />);
    fireEvent.click(screen.getByText('Stopwatch'));
    fireEvent.click(screen.getByTitle('Start'));
    advance(10_000);
    fireEvent.click(screen.getByTitle('Lap'));
    view.rerender(<Timer active={false} />);
    advance(5_000);
    view.unmount();
    vi.setSystemTime(Date.now() + 5_000);
    render(<Timer />);
    fireEvent.click(screen.getByText('Stopwatch'));
    expect(screen.getByText('00:20')).toBeInTheDocument();
    expect(screen.getByText('00:10')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Pause'));
    advance(5_000);
    expect(screen.getByText('00:20')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Reset'));
    expect(screen.getByText('00:00')).toBeInTheDocument();
  });

  it('ignores malformed stored state', () => {
    localStorage.setItem('beacon-timers', '{invalid');
    render(<Timer />);
    startTimer('Tea');
    expect(screen.getByText('Tea')).toBeInTheDocument();
  });

  it('persists custom durations and rings after reload on another view', () => {
    localStorage.setItem('beacon-timer-sound', 'beep');
    const view = render(<Timer />);
    fireEvent.change(screen.getByPlaceholderText('Timer name (optional)'), { target: { value: 'Bread' } });
    fireEvent.change(screen.getByLabelText('Hours'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Seconds'), { target: { value: '3' } });
    fireEvent.click(screen.getByTitle('Start timer'));
    expect(JSON.parse(localStorage.getItem('beacon-timers')!).timers[0].totalMs).toBe(3_723_000);
    advance(3000);
    view.unmount();
    vi.setSystemTime(Date.now() + 3_720_000);
    render(<Timer active={false} />);
    expect(screen.getByText('Bread has finished')).toBeInTheDocument();
    expect(audio.frequencies).toContain(880);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss alarm: Bread' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('rejects invalid durations and lets presets replace custom values', () => {
    render(<Timer />);
    const start = screen.getByTitle('Start timer');
    const minutes = screen.getByLabelText('Minutes');
    const seconds = screen.getByLabelText('Seconds');
    fireEvent.change(minutes, { target: { value: '0' } });
    expect(start).toBeDisabled();
    fireEvent.keyDown(screen.getByPlaceholderText('Timer name (optional)'), { key: 'Enter' });
    expect(JSON.parse(localStorage.getItem('beacon-timers')!).timers).toHaveLength(0);
    fireEvent.change(seconds, { target: { value: '-1' } });
    expect(start).toBeDisabled();
    fireEvent.change(seconds, { target: { value: '1.5' } });
    expect(start).toBeDisabled();
    fireEvent.change(seconds, { target: { value: 'abc' } });
    expect(start).toBeDisabled();
    fireEvent.change(seconds, { target: { value: '999999999999999999999' } });
    expect(start).toBeDisabled();
    fireEvent.click(screen.getByText('10m'));
    expect(start).toBeEnabled();
    expect(minutes).toHaveValue('10');
    expect(seconds).toHaveValue('0');
    fireEvent.click(start);
    expect(JSON.parse(localStorage.getItem('beacon-timers')!).timers[0].totalMs).toBe(600_000);
  });

  it('updates the navigation indicator for running countdowns, not paused timers or stopwatches', () => {
    function Shell() {
      const [running, setRunning] = useState(false);
      return (
        <>
          <Sidebar activeView="dashboard" onChangeView={() => {}} hasRunningTimers={running} />
          <Timer onRunningChange={setRunning} />
        </>
      );
    }
    const view = render(<Shell />);
    const desktop = view.container.querySelector('.sidebar--desktop') as HTMLElement;
    expect(within(desktop).queryByLabelText('Timer — Timer running')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Stopwatch'));
    fireEvent.click(screen.getByTitle('Start'));
    expect(within(desktop).queryByLabelText('Timer — Timer running')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Timers'));
    startTimer('Tea');
    expect(within(desktop).getByLabelText('Timer — Timer running').querySelector('.nav-running-dot')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Pause'));
    expect(within(desktop).queryByLabelText('Timer — Timer running')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Resume'));
    expect(within(desktop).getByLabelText('Timer — Timer running')).toBeInTheDocument();
    advance(60_000);
    expect(within(desktop).queryByLabelText('Timer — Timer running')).not.toBeInTheDocument();
  });

  it('keeps the indicator until every restored running timer is paused or removed', () => {
    const changed = vi.fn();
    const view = render(<Timer onRunningChange={changed} />);
    startTimer('Tea');
    startTimer('Dinner');
    view.unmount();
    changed.mockClear();
    render(<Timer onRunningChange={changed} />);
    expect(changed).toHaveBeenLastCalledWith(true);
    const cards = screen.getAllByTitle('Pause');
    fireEvent.click(cards[0]);
    expect(changed).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getAllByTitle('Remove')[1]);
    expect(changed).toHaveBeenLastCalledWith(false);
  });
});
