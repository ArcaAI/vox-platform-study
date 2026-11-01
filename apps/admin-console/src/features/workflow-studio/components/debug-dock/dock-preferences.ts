'use client';

/**
 * TASK-1114 AC-9 — the debug dock's per-viewer conveniences: open/collapsed, its height, and the
 * inspector's pane sizes. Browser storage only, never anything from the run (a trace carries PHI).
 * Every read and write is wrapped: a private window, blocked site data or a thumbnail capture
 * leaves the dock on its defaults, never broken.
 */
import { useCallback, useState } from 'react';
import type { RunInspectorLayout, RunInspectorLayouts } from '@/shared/run-inspector';

export const DEBUG_DOCK_STORAGE_KEY = 'hope.workflow-studio.debug-dock.v1';
export const DOCK_MIN_HEIGHT = 160;
export const DOCK_MAX_HEIGHT = 720;
export const DOCK_DEFAULT_HEIGHT = 320;

export interface DockPreferences {
  open: boolean;
  height: number;
  layouts: RunInspectorLayouts;
}

const DEFAULTS: DockPreferences = { open: false, height: DOCK_DEFAULT_HEIGHT, layouts: {} };

export function clampDockHeight(height: number): number {
  return Math.round(Math.min(DOCK_MAX_HEIGHT, Math.max(DOCK_MIN_HEIGHT, height)));
}

/** The dock may take at most this share of the editor it sits in (review U-7): the canvas stays visible. */
export const DOCK_MAX_SHARE = 0.7;

/**
 * The tallest the dock may be in an editor `available` px tall: 70% of it, within the absolute
 * bounds. `null` (not measured yet, or no layout) = the absolute maximum.
 */
export function dockMaxHeight(available: number | null): number {
  if (!available || available <= 0) return DOCK_MAX_HEIGHT;
  return Math.max(DOCK_MIN_HEIGHT, Math.min(DOCK_MAX_HEIGHT, Math.floor(available * DOCK_MAX_SHARE)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function layoutOf(value: unknown): RunInspectorLayout | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function read(): DockPreferences {
  try {
    const raw = window.localStorage.getItem(DEBUG_DOCK_STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return DEFAULTS;
    const layouts: RunInspectorLayouts = {};
    const stored = isRecord(parsed.layouts) ? parsed.layouts : {};
    const vertical = layoutOf(stored.vertical);
    const horizontal = layoutOf(stored.horizontal);
    if (vertical) layouts.vertical = vertical;
    if (horizontal) layouts.horizontal = horizontal;
    return {
      open: typeof parsed.open === 'boolean' ? parsed.open : DEFAULTS.open,
      height: typeof parsed.height === 'number' && Number.isFinite(parsed.height) ? clampDockHeight(parsed.height) : DEFAULTS.height,
      layouts,
    };
  } catch {
    return DEFAULTS;
  }
}

function write(preferences: DockPreferences): void {
  try {
    window.localStorage.setItem(DEBUG_DOCK_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Storage unavailable: the dock keeps working for this visit.
  }
}

export function useDockPreferences() {
  const [preferences, setPreferences] = useState<DockPreferences>(read);
  const update = useCallback((patch: (previous: DockPreferences) => DockPreferences) => {
    setPreferences((previous) => {
      const next = patch(previous);
      if (next !== previous) write(next);
      return next;
    });
  }, []);
  const setOpen = useCallback((open: boolean) => update((previous) => (previous.open === open ? previous : { ...previous, open })), [update]);
  const setHeight = useCallback(
    (height: number) =>
      update((previous) => {
        const clamped = clampDockHeight(height);
        return previous.height === clamped ? previous : { ...previous, height: clamped };
      }),
    [update],
  );
  const setLayout = useCallback(
    (group: 'vertical' | 'horizontal', layout: RunInspectorLayout) => update((previous) => ({ ...previous, layouts: { ...previous.layouts, [group]: layout } })),
    [update],
  );
  return { preferences, setOpen, setHeight, setLayout };
}
