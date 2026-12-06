/**
 * SINGLE AUTHORITATIVE `.table-scaler` SIZE CONTEXT (2026-12-06).
 *
 * TablePage owns the single ResizeObserver on `.table-scaler` (`tableScalerRef`)
 * and publishes its measured dimensions here. Subcomponents inside the table
 * (DealerButton, EquityBadgeLayer, HeroVpipTracker, ChipAnimationManager,
 * BombPotOverlay) read this context instead of attaching duplicate
 * ResizeObservers to `.table-scaler` or running synchronous `useLayoutEffect`
 * `setState` measurement loops (React error #185).
 *
 * `null` means no TablePage provider is mounted (e.g. standalone unit tests or
 * storybook harnesses), allowing a component to use its guarded fallback.
 */
import { createContext, useContext } from 'react';

export interface TableScalerSize {
  w: number;
  h: number;
  railBets?: boolean;
  portraitTags?: boolean;
  portraitTaper?: number;
}

export const TableScalerContext = createContext<TableScalerSize | null>(null);

export function useTableScalerSize(): TableScalerSize | null {
  return useContext(TableScalerContext);
}
