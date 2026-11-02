"use client";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="error-shell">
      <section className="error-card">
        <span className="error-mark">n</span>
        <p className="eyebrow">WORKSPACE UNAVAILABLE</p>
        <h1>We could not open this view.</h1>
        <p>The activity API fallback normally keeps the workspace available. Try the request again; if it continues, check the Neuron web deployment logs.</p>
        <button type="button" onClick={reset}>Try again</button>
      </section>
    </main>
  );
}
