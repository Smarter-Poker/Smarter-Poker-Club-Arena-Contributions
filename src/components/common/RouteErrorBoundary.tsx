/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  ROUTE ERROR BOUNDARY — Per-Route Error Catching
 * ═══════════════════════════════════════════════════════════════════════════════
 * Lightweight error boundary for individual routes. If a page component crashes,
 * only that page shows an error — navigation stays alive so the user can go back.
 * Resets automatically when the URL changes.
 */

import { Component, ReactNode } from 'react';
import { EmptyState } from './EmptyState';
import {
  claimChunkErrorForBoundary,
  hardReload,
  reportExhaustedChunkLoad,
} from '../../utils/lazyWithRetry';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  /** A stale chunk is being replaced by a cache-busted reload. */
  chunkRecovering: boolean;
}

export default class RouteErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, chunkRecovering: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, chunkRecovering: false };
  }

  componentDidCatch(error: Error) {
    // Stale chunks after a deploy: one shared, build-keyed guarded hard
    // reload (utils/lazyWithRetry), the same recovery every boundary uses.
    const chunk = claimChunkErrorForBoundary(error);
    if (chunk === 'recovering') {
      this.setState({ chunkRecovering: true });
      return;
    }
    if (chunk === 'exhausted') {
      reportExhaustedChunkLoad(error, 'RouteErrorBoundary');
      return;
    }
    console.error('[RouteErrorBoundary] Caught:', error.message);
  }

  handleReload = () => {
    this.setState({ hasError: false, error: null, chunkRecovering: false });
    void hardReload(undefined, { force: true });
  };

  render() {
    if (this.state.hasError) {
      if (this.state.chunkRecovering) return null;
      return (
        <EmptyState
          icon="ROUTE"
          eyebrow="Route Recovery"
          tone="error"
          title="This Page Ran Into An Issue"
          description="Reload The Latest Poker Arena Assets, Or Return To The Previous Page. Your Navigation Shell And Active Session Remain Available."
          action={{ label: 'Reload Page', onClick: this.handleReload }}
          secondaryAction={{ label: 'Go Back', onClick: () => window.history.back() }}
        />
      );
    }

    return this.props.children;
  }
}
