import { Component, lazy, Suspense, type ComponentType, type ReactNode } from "react";

type Extra = {
  /** Shown while the chunk loads. */
  loading?: ReactNode;
  /** Shown when the chunk can't load (offline, not yet cached). */
  failed?: ReactNode;
  /** Called once when the chunk can't load, to close or explain the view. */
  onFail?: () => void;
};

class Contained extends Component<{ failed: ReactNode; onFail?: () => void; children: ReactNode }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() { return { error: true }; }
  componentDidCatch() { this.props.onFail?.(); }
  render() { return this.state.error ? this.props.failed : this.props.children; }
}

/**
 * A view loaded on first use. Its chunk is optional in the service worker, so offline it may be
 * missing: a failed load stays inside this view instead of taking down the surface around it,
 * and the next mount tries again (React.lazy alone would keep the failure for good).
 */
export function optionalView<P extends object>(load: () => Promise<ComponentType<P>>) {
  const fresh = () => lazy(() => load().then((view) => ({ default: view }), (error: unknown) => { current = fresh(); throw error; }));
  let current = fresh();
  return function OptionalView({ loading = null, failed = null, onFail, ...props }: P & Extra) {
    const View = current;
    return <Contained failed={failed} onFail={onFail}><Suspense fallback={loading}><View {...(props as P)} /></Suspense></Contained>;
  };
}
