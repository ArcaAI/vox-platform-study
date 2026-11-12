'use client';

/**
 * Last-resort boundary: renders only when the root layout itself throws, so it replaces the whole
 * document and cannot rely on the layout's providers or stylesheet. It logs nothing: the server
 * already wrote one `Request failed` line (with this error's digest) from `onRequestError`
 * (TASK-1180 FE-1), and a browser-side line would be a second one.
 */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif' }}>
        <main style={{ minHeight: '100svh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}>
          <div>
            <h1 style={{ fontSize: 20, margin: 0 }}>Something went wrong</h1>
            <p style={{ color: '#555' }}>An unexpected error occurred. Try again, or contact your administrator if it persists.</p>
            <button type="button" onClick={() => reset()}>
              Try again
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
