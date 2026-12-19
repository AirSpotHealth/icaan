"use client";
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="venue-page">
      <h1>We couldn’t load this page.</h1>
      <p>Your measurements have not been changed.</p>
      <button className="button" onClick={reset}>
        Try again
      </button>
      <p>
        <a href="/">Back to the map</a>
      </p>
    </main>
  );
}
