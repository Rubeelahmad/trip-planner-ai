"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";

type Dep = string | number | boolean | null | undefined;

export interface ApiState<T> {
  /** Last successfully loaded data — kept while a reload/filter change is
   * in flight, so tables don't flash empty between pages/filters. */
  data: T | undefined;
  error: string | null;
  /** The HTTP status of the last error, when it came from the API (e.g.
   * to tell a 404 "nothing here yet" apart from a real failure). */
  errorStatus: number | null;
  /** True until the request for the *current* deps has settled. */
  loading: boolean;
  reload: () => void;
  /** Patch the cached data after a mutation returns fresh rows. */
  setData: (updater: T | ((prev: T | undefined) => T)) => void;
}

/**
 * Loads data for a dashboard view and re-loads whenever `deps` change.
 *
 * Written so no state is set synchronously inside an effect (this repo
 * lints `react-hooks/set-state-in-effect`): "loading" is derived by
 * comparing the key the stored result was fetched for against the key of
 * the current deps, instead of toggling a boolean at request start.
 */
export function useApi<T>(fetcher: () => Promise<T>, deps: readonly Dep[] = []): ApiState<T> {
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify([...deps, nonce]);
  const [state, setState] = useState<{ key: string | null; data: T | undefined; error: string | null; errorStatus: number | null }>({
    key: null,
    data: undefined,
    error: null,
    errorStatus: null,
  });

  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    let cancelled = false;
    fetcherRef.current().then(
      (data) => {
        if (!cancelled) setState({ key, data, error: null, errorStatus: null });
      },
      (err: unknown) => {
        if (!cancelled) {
          setState((s) => ({
            key,
            data: s.data,
            error: err instanceof Error ? err.message : "Something went wrong.",
            errorStatus: err instanceof ApiError ? err.status ?? null : null,
          }));
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const setData = useCallback((updater: T | ((prev: T | undefined) => T)) => {
    setState((s) => ({
      ...s,
      data: typeof updater === "function" ? (updater as (prev: T | undefined) => T)(s.data) : updater,
    }));
  }, []);

  return {
    data: state.data,
    error: state.key === key ? state.error : null,
    errorStatus: state.key === key ? state.errorStatus : null,
    loading: state.key !== key,
    reload,
    setData,
  };
}

/** Wraps an async mutation with a busy flag + error message for a button. */
export function useMutation<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (...args: A): Promise<R | undefined> => {
      setBusy(true);
      setError(null);
      try {
        return await fn(...args);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Something went wrong.");
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [fn]
  );
  return { run, busy, error, setError };
}
