"use client";

import { useMemo, useSyncExternalStore } from "react";

const KEY = "fpl-favourite-leagues";
const listeners = new Set<() => void>();

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  // pick up changes made in other tabs
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) callback();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function parse(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const ids: unknown = JSON.parse(raw);
    return Array.isArray(ids)
      ? ids.filter((id): id is number => Number.isInteger(id))
      : [];
  } catch {
    return [];
  }
}

function toggleFavourite(id: number) {
  const ids = parse(read());
  const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  try {
    if (next.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    return;
  }
  listeners.forEach((cb) => cb());
}

/**
 * Ids of the leagues the user has hearted, kept in localStorage.
 * Hydration-safe: the server snapshot is always empty.
 */
export function useFavouriteLeagues(): [Set<number>, (id: number) => void] {
  // the raw string is the snapshot so it stays referentially stable
  const raw = useSyncExternalStore(subscribe, read, () => null);
  const favourites = useMemo(() => new Set(parse(raw)), [raw]);
  return [favourites, toggleFavourite];
}
