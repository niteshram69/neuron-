export default function Loading() {
  return (
    <main className="loading-shell" aria-busy="true" aria-label="Loading Neuron workspace">
      <aside className="loading-sidebar"><span className="loading-mark">n</span><i /><i /><i /><i /><i /></aside>
      <section className="loading-content">
        <div className="loading-topbar"><span /><span /></div>
        <div className="loading-heading"><i /><b /><em /></div>
        <div className="loading-stats"><i /><i /><i /><i /></div>
        <div className="loading-panels"><i /><i /></div>
      </section>
    </main>
  );
}
