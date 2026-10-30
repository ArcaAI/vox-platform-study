/**
 * @arcaai/vox - useDocumentTemplatePreferences Hook (TASK-1102)
 *
 * The signed-in clinician's OWN document-template bindings — the DOCTOR tier of the resolution
 * chain: which catalog template they prefer per visit type, generally or per department.
 *
 * Backed by `users/me/document-template-assignments`. A binding is optimistic-concurrency
 * guarded: PUT and DELETE carry `If-Match` with the row's `version`. `set` and `clear` take it from
 * the loaded list (or an explicit `expectedVersion`), reading the single binding when the list does
 * not hold it; `"0"` means "create". A stale version is a 412 the caller can answer with `refresh()`.
 *
 * A browser caller is a person acting as themselves, so there is no `clinicianUserId` here — that
 * is for machine credentials (`@arcaai/vox-node`'s `hope.documentTemplates.preferences`).
 *
 * `bindings` is `null` until the first read resolves (or after one fails) and `[]` when the doctor
 * has none: unknown is not empty.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MyDocumentTemplateAssignment } from '@arcaai/types';
import { useApiOperation } from './useApiOperation';
import { DOCUMENT_TEMPLATE_ENDPOINTS } from '../core/constants';
import { isAgenticError } from '../utils/errorUtils';
import { ifMatchFor } from '../utils/occ';

/** Names one binding. `visitTypeKey` is `new-visit`, `revisit`, or `''`/`'any'` for every visit type. */
export interface DocumentTemplateBindingKey {
  visitTypeKey: string;
  /** Absent = the doctor's general binding (every department without its own). */
  departmentId?: string;
}

export interface SetDocumentTemplateBindingInput extends DocumentTemplateBindingKey {
  /** A slug from `useDocumentTemplateResolution().selectable`. */
  documentTemplateSlug: string;
  /** Override the version used as `If-Match` (`0` = create). Default: the loaded binding's, else a single read. */
  expectedVersion?: number;
}

export interface ClearDocumentTemplateBindingInput extends DocumentTemplateBindingKey {
  expectedVersion?: number;
}

export interface UseDocumentTemplatePreferencesReturn {
  /** The doctor's bindings, or `null` when not yet read / the read failed. */
  bindings: MyDocumentTemplateAssignment[] | null;
  isLoading: boolean;
  error: Error | null;
  /** Re-read the list (optionally one department's). Resolves to `null` rather than rejecting. */
  refresh: (options?: { departmentId?: string }) => Promise<MyDocumentTemplateAssignment[] | null>;
  /** Create or replace a binding. Rejects on 400/403/412 so the form can show why. */
  set: (input: SetDocumentTemplateBindingInput) => Promise<MyDocumentTemplateAssignment>;
  /** Remove a binding; resolution then falls through to the next tier. */
  clear: (input: ClearDocumentTemplateBindingInput) => Promise<void>;
}

const normalise = (visitTypeKey: string): string => (visitTypeKey === 'any' ? '' : visitTypeKey);

function bindingUrl(key: DocumentTemplateBindingKey): string {
  const base = DOCUMENT_TEMPLATE_ENDPOINTS.MY_ASSIGNMENT(key.visitTypeKey);
  return key.departmentId ? `${base}?departmentId=${encodeURIComponent(key.departmentId)}` : base;
}

function matches(row: MyDocumentTemplateAssignment, key: DocumentTemplateBindingKey): boolean {
  return row.visitTypeKey === normalise(key.visitTypeKey) && (row.departmentId ?? undefined) === key.departmentId;
}

export function useDocumentTemplatePreferences(): UseDocumentTemplatePreferencesReturn {
  const { execute, isLoading, error } = useApiOperation('useDocumentTemplatePreferences');
  const [bindings, setBindings] = useState<MyDocumentTemplateAssignment[] | null>(null);
  // `set`/`clear` read the freshest list without re-creating their callbacks on every change.
  const bindingsRef = useRef<MyDocumentTemplateAssignment[] | null>(null);
  const store = useCallback((next: MyDocumentTemplateAssignment[] | null) => {
    bindingsRef.current = next;
    setBindings(next);
  }, []);

  const refresh = useCallback(
    async (options?: { departmentId?: string }): Promise<MyDocumentTemplateAssignment[] | null> => {
      try {
        return await execute<MyDocumentTemplateAssignment[] | null>('listDocumentTemplateBindings', async (client) => {
          const url = options?.departmentId
            ? `${DOCUMENT_TEMPLATE_ENDPOINTS.MY_ASSIGNMENTS}?departmentId=${encodeURIComponent(options.departmentId)}`
            : DOCUMENT_TEMPLATE_ENDPOINTS.MY_ASSIGNMENTS;
          const rows = await client.get<MyDocumentTemplateAssignment[]>(url);
          const data = Array.isArray(rows) ? rows : null;
          store(data);
          return data;
        });
      } catch {
        store(null);
        return null;
      }
    },
    [execute, store],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const set = useCallback(
    (input: SetDocumentTemplateBindingInput) =>
      execute<MyDocumentTemplateAssignment>('setDocumentTemplateBinding', async (client) => {
        let version = input.expectedVersion ?? bindingsRef.current?.find((row) => matches(row, input))?.version;
        if (version === undefined) {
          try {
            version = (await client.get<MyDocumentTemplateAssignment>(bindingUrl(input))).version;
          } catch (readError) {
            if (!isAgenticError(readError) || readError.code !== 'NOT_FOUND') throw readError;
            version = 0; // no binding yet: create intent
          }
        }
        const saved = await client.putWithIfMatch<MyDocumentTemplateAssignment>(
          bindingUrl(input),
          { documentTemplateSlug: input.documentTemplateSlug },
          ifMatchFor(version),
        );
        const rest = (bindingsRef.current ?? []).filter((row) => !matches(row, input));
        store([...rest, saved]);
        return saved;
      }),
    [execute, store],
  );

  const clear = useCallback(
    (input: ClearDocumentTemplateBindingInput) =>
      execute<void>('clearDocumentTemplateBinding', async (client) => {
        const version =
          input.expectedVersion ??
          bindingsRef.current?.find((row) => matches(row, input))?.version ??
          (await client.get<MyDocumentTemplateAssignment>(bindingUrl(input))).version;
        await client.deleteWithIfMatch<MyDocumentTemplateAssignment>(bindingUrl(input), ifMatchFor(version));
        store((bindingsRef.current ?? []).filter((row) => !matches(row, input)));
      }),
    [execute, store],
  );

  return { bindings, isLoading, error, refresh, set, clear };
}
