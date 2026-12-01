import type { ReactNode } from 'react';
import './globals.css';

export const metadata = {
  title: 'Basil & Brass Events — RSVP system',
  description: 'Guest list in, final headcount out. Never confidently wrong.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
