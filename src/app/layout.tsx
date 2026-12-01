import type { ReactNode } from 'react';

export const metadata = {
  title: 'Basil & Brass Events — RSVP system',
  description: 'Guest list in, final headcount out. Never confidently wrong.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          padding: '3rem 1.5rem',
          fontFamily:
            'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
          background: '#faf8f5',
          color: '#1c1917',
        }}
      >
        {children}
      </body>
    </html>
  );
}
